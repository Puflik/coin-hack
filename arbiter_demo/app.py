import asyncio
import logging
from collections import defaultdict
from dataclasses import dataclass
from datetime import datetime, timezone
from hmac import compare_digest
from typing import Annotated
from uuid import uuid4

from aiohttp import web
from pydantic import BaseModel, ConfigDict, Field, StringConstraints, ValidationError

from tg_bot.backend import (
    HISTORY_LIMIT, REPORT_TEXT_LIMIT, ArbiterContext, ArbiterQuestion,
    Balance, DemoCase, History, ReportReceipt, Transaction,
)

from .arbiter import Arbiter, Dispute, review

logger = logging.getLogger(__name__)


class PrivateChatRequest(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")

    telegram_user_id: Annotated[int, Field(gt=0)]
    chat_id: Annotated[int, Field(gt=0)]


class ReportRequest(PrivateChatRequest):
    text: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=REPORT_TEXT_LIMIT)]
    demo_case: DemoCase = "missing_payment"


class ArbiterChatRequest(PrivateChatRequest):
    question: ArbiterQuestion
    context: ArbiterContext | None = None


@dataclass
class Report:
    request: ReportRequest
    receipt: ReportReceipt
    approved_amount: int | None = None


def error(status: int, code: str) -> web.Response:
    return web.json_response({"code": code}, status=status)


def authorized(request: web.Request, token: str) -> bool:
    return compare_digest(request.headers.get("Authorization", "").encode(), f"Bearer {token}".encode())


class DemoWallet:
    def __init__(self) -> None:
        self.transactions = [
            Transaction(
                occurred_at=datetime(2026, 12, 1, 9, tzinfo=timezone.utc),
                amount=154,
                description="Начальный учебный баланс",
            ),
            Transaction(
                occurred_at=datetime(2026, 12, 2, 9, tzinfo=timezone.utc),
                amount=10,
                description="Учебное начисление за регистрацию участников",
            ),
        ]
        self.paid = False
        self.request_keys: dict[str, str] = {}
        self.lock = asyncio.Lock()

    def dispute(self, case: DemoCase) -> Dispute:
        if case == "already_paid":
            return Dispute(minutes=(120,), hourly_rate=5, paid=True)
        if case == "unconfirmed_participation":
            return Dispute(minutes=(), hourly_rate=6, paid=False)
        return Dispute(minutes=(90, 120), hourly_rate=6, paid=self.paid)

    def amount(self) -> int:
        return sum(item.amount for item in self.transactions)


class DemoServer:
    def __init__(self, arbiter: Arbiter, api_token: str, admin_token: str) -> None:
        self.arbiter = arbiter
        self.api_token = api_token
        self.admin_token = admin_token
        self.wallets: defaultdict[int, DemoWallet] = defaultdict(DemoWallet)
        self.reports: dict[str, Report] = {}

    def wallet_from_query(self, request: web.Request) -> DemoWallet | None:
        try:
            telegram_id = int(request.query.get("telegram_user_id", ""))
        except ValueError:
            return None
        return self.wallets[telegram_id] if telegram_id > 0 else None

    async def balance(self, request: web.Request) -> web.Response:
        if not authorized(request, self.api_token):
            return error(401, "unauthorized")
        wallet = self.wallet_from_query(request)
        if wallet is None:
            return error(400, "invalid_telegram_user_id")
        return web.json_response(Balance(amount=wallet.amount(), demo=True).model_dump(mode="json"))

    async def history(self, request: web.Request) -> web.Response:
        if not authorized(request, self.api_token):
            return error(401, "unauthorized")
        wallet = self.wallet_from_query(request)
        if wallet is None:
            return error(400, "invalid_telegram_user_id")
        try:
            limit = int(request.query.get("limit", str(HISTORY_LIMIT)))
            if not 1 <= limit <= HISTORY_LIMIT:
                raise ValueError
        except ValueError:
            return error(400, "invalid_limit")
        items = list(reversed(wallet.transactions[-limit:]))
        return web.json_response(History(items=items, demo=True).model_dump(mode="json"))

    async def create_report(self, request: web.Request) -> web.Response:
        if not authorized(request, self.api_token):
            return error(401, "unauthorized")
        key = request.headers.get("Idempotency-Key", "")
        if not 1 <= len(key) <= 128:
            return error(400, "invalid_report")
        try:
            payload = ReportRequest.model_validate_json(await request.read())
        except ValidationError:
            return error(422, "invalid_report")
        if payload.chat_id != payload.telegram_user_id:
            return error(422, "invalid_report")

        wallet = self.wallets[payload.telegram_user_id]
        async with wallet.lock:
            if existing_id := wallet.request_keys.get(key):
                existing = self.reports[existing_id]
                if existing.request != payload:
                    return error(409, "idempotency_conflict")
                return web.json_response(existing.receipt.model_dump(mode="json"))

            decision = await review(self.arbiter, wallet.dispute(payload.demo_case))
            receipt = ReportReceipt(report_id=uuid4().hex, status="accepted", demo_review=decision)
            self.reports[receipt.report_id] = Report(payload, receipt)
            wallet.request_keys[key] = receipt.report_id
            logger.info(
                "Учебное обращение принято. Сценарий %s, арбитр %s, исход %s.",
                payload.demo_case, decision.source, decision.outcome,
            )
            return web.json_response(receipt.model_dump(mode="json"), status=201)

    async def chat(self, request: web.Request) -> web.Response:
        if not authorized(request, self.api_token):
            return error(401, "unauthorized")
        try:
            payload = ArbiterChatRequest.model_validate_json(await request.read())
        except ValidationError:
            return error(422, "invalid_arbiter_question")
        if payload.chat_id != payload.telegram_user_id:
            return error(422, "invalid_arbiter_question")
        wallet = self.wallets[payload.telegram_user_id]
        reply = await self.arbiter.chat(
            payload.question, payload.context, wallet.amount(), list(reversed(wallet.transactions[-HISTORY_LIMIT:])),
        )
        if reply is None:
            return error(503, "arbiter_unavailable")
        logger.info(
            "Арбитр ответил в диалоге. Источник %s, тема %s.",
            self.arbiter.source, reply.context.topic if reply.context else "redirect",
        )
        return web.json_response(reply.model_dump(mode="json"))

    async def approve(self, request: web.Request) -> web.Response:
        if not authorized(request, self.admin_token):
            return error(401, "unauthorized")
        report_id = request.match_info["report_id"]
        report = self.reports.get(report_id)
        if report is None:
            return error(404, "report_not_found")
        wallet = self.wallets[report.request.telegram_user_id]
        async with wallet.lock:
            if report.approved_amount is None:
                dispute = wallet.dispute(report.request.demo_case)
                if dispute.paid:
                    return error(409, "already_paid")
                decision = report.receipt.demo_review
                if (
                    decision is None or decision.outcome != "recommend_payment"
                    or dispute.expected_outcome() != "recommend_payment"
                ):
                    return error(409, "review_required")
                amount = dispute.amount()
                wallet.transactions.append(Transaction(
                    occurred_at=datetime.now(timezone.utc), amount=amount,
                    description=f"Исправление пропущенного начисления · обращение {report_id}",
                ))
                wallet.paid = True
                report.approved_amount = amount
                logger.info("Оператор подтвердил учебное начисление на %d PSH.", amount)
            return web.json_response({
                "report_id": report_id, "status": "approved",
                "amount": report.approved_amount, "balance": wallet.amount(),
            })


async def health(_request: web.Request) -> web.Response:
    return web.json_response({"status": "ok"})


def create_app(arbiter: Arbiter, *, api_token: str, admin_token: str) -> web.Application:
    demo = DemoServer(arbiter, api_token, admin_token)
    app = web.Application(client_max_size=32_000)

    async def pshik_review(request: web.Request) -> web.Response:
        if not authorized(request, api_token):
            logger.warning("Пшик: запрос на разбор отклонён: неверный служебный токен.")
            return error(401, "unauthorized")
        try:
            data = await request.json()
            if not isinstance(data.get("paid"), bool):
                raise ValueError()
            # Attendance is only supplied after independent confirmation by the platform.
            minutes = data.get("confirmed_minutes", [])
            rate = data.get("hourly_rate")
            if not isinstance(minutes, list) or any(type(x) is not int or x < 0 for x in minutes):
                raise ValueError()
            if rate is not None and (type(rate) is not int or rate < 0):
                raise ValueError()
            logger.info("Пшик: получен запрос на разбор обращения.")
            result = await review(arbiter, Dispute(tuple(minutes), rate, data["paid"]))
            logger.info("Пшик: разбор завершён; исход %s, источник %s.", result.outcome, result.source)
            return web.json_response(result.model_dump(mode="json"))
        except (ValueError, TypeError, KeyError):
            logger.warning("Пшик: запрос на разбор отклонён: некорректные данные.")
            return error(400, "invalid_facts")

    app.add_routes([
        web.get("/health", health),
        web.post("/internal/pshik/review", pshik_review),
        web.get("/api/v1/wallet/balance", demo.balance),
        web.get("/api/v1/wallet/history", demo.history),
        web.post("/api/v1/reports", demo.create_report),
        web.post("/api/v1/demo/arbiter/chat", demo.chat),
        web.post("/api/v1/demo/reports/{report_id}/approve", demo.approve),
    ])
    return app
