import asyncio
import logging
from collections import defaultdict
from dataclasses import dataclass
from datetime import datetime, timezone
from hmac import compare_digest
from itertools import islice
from typing import Annotated
from uuid import uuid4

from aiohttp import web
from pydantic import BaseModel, ConfigDict, Field, StringConstraints, ValidationError

from .contracts import (
    HISTORY_LIMIT, REPORTS_LIMIT, REPORT_TEXT_LIMIT, ArbiterContext, ArbiterQuestion,
    Balance, CoinAmount, DemoCase, DemoReview, History, ReportList, ReportReceipt, ReportSummary, Transaction,
)

from . import agents
from .arbiter import Arbiter, Dispute, ModelArbiter, review
from .traffic import ModelBusy, ModelQuotaExhausted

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


class PshikFacts(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")

    confirmed_minutes: Annotated[list[Annotated[int, Field(ge=0)]], Field(max_length=1000)] = Field(default_factory=list)
    hourly_rate: Annotated[int, Field(ge=0)] | None = None
    paid: bool
    expected: Annotated[int, Field(ge=0)] | None = None
    seconds: Annotated[int, Field(ge=0)] | None = None


class PshikChatRequest(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")

    question: ArbiterQuestion
    context: ArbiterContext | None = None
    balance: CoinAmount
    transactions: Annotated[list[Transaction], Field(max_length=HISTORY_LIMIT)]


@dataclass
class Report:
    request: ReportRequest
    receipt: ReportReceipt
    decision: DemoReview | None = None
    approved_amount: int | None = None

    def summary(self, *, payout_exists: bool) -> ReportSummary:
        report_id = self.receipt.report_id
        if self.approved_amount is not None:
            return ReportSummary(report_id=report_id, status="approved", amount=self.approved_amount)
        if self.decision is None:
            return ReportSummary(report_id=report_id, status="in_review")
        if self.decision.outcome == "recommend_payment":
            if payout_exists:
                return ReportSummary(report_id=report_id, status="already_paid")
            return ReportSummary(report_id=report_id, status="awaiting_approval", demo_review=self.decision)
        return ReportSummary(report_id=report_id, status=self.decision.outcome, demo_review=self.decision)


def error(status: int, code: str) -> web.Response:
    return web.json_response({"code": code}, status=status)


def authorized(request: web.Request, token: str) -> bool:
    return compare_digest(request.headers.get("Authorization", "").encode(), f"Bearer {token}".encode())


@web.middleware
async def model_errors(request: web.Request, handler) -> web.StreamResponse:
    try:
        return await handler(request)
    except ModelBusy as exc:
        return web.json_response(
            {"code": "arbiter_busy"}, status=429, headers={"Retry-After": str(exc.retry_after)},
        )
    except ModelQuotaExhausted:
        return error(402, "arbiter_quota_exhausted")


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
        self.review_tasks: set[asyncio.Task[None]] = set()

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

    async def list_reports(self, request: web.Request) -> web.Response:
        if not authorized(request, self.api_token):
            return error(401, "unauthorized")
        wallet = self.wallet_from_query(request)
        if wallet is None:
            return error(400, "invalid_telegram_user_id")
        try:
            limit = int(request.query.get("limit", str(REPORTS_LIMIT)))
            if not 1 <= limit <= REPORTS_LIMIT:
                raise ValueError
        except ValueError:
            return error(400, "invalid_limit")

        recent_ids = islice(reversed(wallet.request_keys.values()), limit)
        recent = (self.reports[report_id] for report_id in recent_ids)
        items = [
            report.summary(payout_exists=wallet.dispute(report.request.demo_case).paid)
            for report in recent
        ]
        return web.json_response(ReportList(items=items, demo=True).model_dump(mode="json"))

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

            receipt = ReportReceipt(report_id=uuid4().hex, status="accepted")
            report = Report(payload, receipt)
            self.reports[receipt.report_id] = report
            wallet.request_keys[key] = receipt.report_id
            task = asyncio.create_task(self.review_report(report, wallet.dispute(payload.demo_case)))
            self.review_tasks.add(task)
            task.add_done_callback(self.review_tasks.discard)
        logger.info("Учебное обращение принято. Сценарий %s.", payload.demo_case)
        return web.json_response(receipt.model_dump(mode="json"), status=201)

    async def review_report(self, report: Report, dispute: Dispute) -> None:
        try:
            decision = await review(self.arbiter, dispute)
        except Exception as exc:
            logger.warning("Учебное обращение требует ручной проверки (%s).", type(exc).__name__)
            decision = DemoReview(
                outcome="needs_review", source=self.arbiter.source,
                explanation="Арбитр сейчас недоступен. Нужна ручная проверка обращения.",
            )
        report.decision = decision
        logger.info("Учебное обращение проверено. Арбитр %s, исход %s.", decision.source, decision.outcome)

    async def stop_reviews(self, _app: web.Application) -> None:
        tasks = tuple(self.review_tasks)
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)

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
                decision = report.decision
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


def create_app(arbiter: Arbiter, *, api_token: str, admin_token: str,
               pshik_token: str = "", chat_token: str = "") -> web.Application:
    demo = DemoServer(arbiter, api_token, admin_token)
    app = web.Application(client_max_size=32_000, middlewares=[model_errors])
    app.on_cleanup.append(demo.stop_reviews)
    app.add_routes([
        web.get("/health", health),
        web.get("/api/v1/wallet/balance", demo.balance),
        web.get("/api/v1/wallet/history", demo.history),
        web.get("/api/v1/reports", demo.list_reports),
        web.post("/api/v1/reports", demo.create_report),
        web.post("/api/v1/demo/arbiter/chat", demo.chat),
        web.post("/api/v1/demo/reports/{report_id}/approve", demo.approve),
    ])
    if pshik_token:
        async def pshik_metrics(request: web.Request) -> web.Response:
            if not authorized(request, pshik_token):
                return error(401, "unauthorized")
            metrics = arbiter.metrics() if isinstance(arbiter, ModelArbiter) else None
            return web.json_response({"source": arbiter.source, "queue": metrics},
                                     headers={"Cache-Control": "no-store"})

        async def pshik_review(request: web.Request) -> web.Response:
            if not authorized(request, pshik_token):
                return error(401, "unauthorized")
            try:
                facts = PshikFacts.model_validate_json(await request.read())
            except ValidationError:
                return error(400, "invalid_facts")
            if facts.seconds is not None and facts.seconds // 60 != sum(facts.confirmed_minutes):
                return error(400, "inconsistent_duration")
            dispute = Dispute(tuple(facts.confirmed_minutes), facts.hourly_rate, facts.paid, facts.seconds)
            if facts.expected is not None and facts.hourly_rate and facts.expected != dispute.amount():
                decision = DemoReview(
                    outcome="needs_review", source=arbiter.source,
                    explanation="Расчёт по табелю расходится с ожидаемой суммой. Нужна проверка оператора.",
                )
            else:
                decision = await review(arbiter, dispute)
            return web.json_response(decision.model_dump(mode="json"))

        async def agent_task(request: web.Request) -> web.Response:
            if not authorized(request, pshik_token):
                return error(401, "unauthorized")
            schema, handler = {
                "triage": (agents.TextCase, agents.triage),
                "issuer": (agents.Application, agents.issue),
                "auditor": (agents.Audit, agents.audit),
            }[request.match_info["role"]]
            try:
                payload = schema.model_validate_json(await request.read())
            except ValidationError:
                return error(400, "invalid_facts")
            predictor = arbiter if isinstance(arbiter, ModelArbiter) else None
            return web.json_response(await handler(predictor, payload))

        app.add_routes([
            web.post("/internal/pshik/{role:triage|issuer|auditor}", agent_task),
            web.post("/internal/pshik/metrics", pshik_metrics),
            web.post("/internal/pshik/review", pshik_review),
        ])
    if chat_token or pshik_token:
        async def pshik_chat(request: web.Request) -> web.Response:
            if not authorized(request, chat_token or pshik_token):
                return error(401, "unauthorized")
            try:
                payload = PshikChatRequest.model_validate_json(await request.read())
            except ValidationError:
                return error(422, "invalid_arbiter_question")
            reply = await arbiter.chat(payload.question, payload.context, payload.balance, payload.transactions, demo=False)
            return web.json_response(reply.model_dump(mode="json")) if reply else error(503, "arbiter_unavailable")

        app.router.add_post("/internal/pshik/chat", pshik_chat)
    return app
