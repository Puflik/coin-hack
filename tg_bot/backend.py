from __future__ import annotations

from asyncio import TimeoutError
from datetime import datetime, timezone
from typing import Annotated, Literal, Protocol, TypeVar

from aiohttp import ClientError, ClientSession
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, StringConstraints, ValidationError
from yarl import URL

HISTORY_LIMIT = 10
REPORT_TEXT_LIMIT = 2_000
CoinAmount = Annotated[int, Field(ge=-(2**63), le=2**63 - 1)]


class Balance(BaseModel):
    model_config = ConfigDict(strict=True)

    amount: CoinAmount


class Transaction(BaseModel):
    model_config = ConfigDict(strict=True)

    occurred_at: AwareDatetime
    amount: CoinAmount
    description: Annotated[
        str, StringConstraints(strip_whitespace=True, min_length=1, max_length=160)
    ]


class History(BaseModel):
    model_config = ConfigDict(strict=True)

    items: Annotated[list[Transaction], Field(max_length=HISTORY_LIMIT)]


class ReportReceipt(BaseModel):
    model_config = ConfigDict(strict=True)

    report_id: Annotated[str, StringConstraints(pattern=r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")]
    status: Literal["accepted"]


class ErrorResponse(BaseModel):
    model_config = ConfigDict(strict=True)

    code: str


class BackendError(Exception):
    """Сервер вернул неожиданный статус или ответ вне контракта."""


class BackendUnavailable(BackendError):
    """Сервис временно недоступен или ответ не пришёл вовремя."""


class ReportRejected(BackendError):
    """Сервер отклонил текст по правилам валидации."""


class Backend(Protocol):
    @property
    def is_demo(self) -> bool: ...

    async def get_balance(self, *, telegram_user_id: int) -> Balance | None: ...

    async def get_history(self, *, telegram_user_id: int) -> History | None: ...

    async def create_report(
        self, *, telegram_user_id: int, chat_id: int, text: str, request_id: str
    ) -> ReportReceipt: ...


class StubBackend:
    is_demo = True

    async def get_balance(self, *, telegram_user_id: int) -> Balance:
        return Balance(amount=10 + telegram_user_id % 10)

    async def get_history(self, *, telegram_user_id: int) -> History:
        balance = await self.get_balance(telegram_user_id=telegram_user_id)
        return History(
            items=[
                Transaction(
                    occurred_at=datetime(2026, 12, 1, 9, tzinfo=timezone.utc),
                    amount=balance.amount,
                    description="Пример начисления за помощь на мероприятии",
                )
            ]
        )

    async def create_report(
        self, *, telegram_user_id: int, chat_id: int, text: str, request_id: str
    ) -> ReportReceipt:
        return ReportReceipt(report_id="demo", status="accepted")


ResponseModel = TypeVar("ResponseModel", bound=BaseModel)


class HttpBackend:
    is_demo = False

    def __init__(self, session: ClientSession, base_url: URL) -> None:
        self._session = session
        self._base_url = base_url

    async def get_balance(self, *, telegram_user_id: int) -> Balance | None:
        return await self._request(
            "GET", "wallet/balance", Balance,
            params={"telegram_user_id": telegram_user_id},
        )

    async def get_history(self, *, telegram_user_id: int) -> History | None:
        return await self._request(
            "GET", "wallet/history", History,
            params={"telegram_user_id": telegram_user_id, "limit": HISTORY_LIMIT},
        )

    async def create_report(
        self, *, telegram_user_id: int, chat_id: int, text: str, request_id: str
    ) -> ReportReceipt:
        receipt = await self._request(
            "POST", "reports", ReportReceipt,
            body={"telegram_user_id": telegram_user_id, "chat_id": chat_id, "text": text},
            idempotency_key=request_id,
        )
        if receipt is None:
            raise BackendError
        return receipt

    async def _request(
        self,
        method: Literal["GET", "POST"],
        endpoint: str,
        model: type[ResponseModel],
        *,
        params: dict[str, int] | None = None,
        body: dict[str, int | str] | None = None,
        idempotency_key: str | None = None,
    ) -> ResponseModel | None:
        url = self._base_url / "api" / "v1" / endpoint
        headers = {"Idempotency-Key": idempotency_key} if idempotency_key else None
        try:
            async with self._session.request(
                method, url, params=params, json=body, headers=headers, allow_redirects=False
            ) as response:
                status = response.status
                if status in {408, 429} or 500 <= status <= 599:
                    raise BackendUnavailable
                expected_statuses = {200} if method == "GET" else {200, 201}
                if status in expected_statuses:
                    return model.model_validate_json(await response.read())
                if method == "POST" and status in {400, 422}:
                    error = ErrorResponse.model_validate_json(await response.read())
                    if error.code == "invalid_report":
                        raise ReportRejected
                if method == "GET" and status == 404:
                    error = ErrorResponse.model_validate_json(await response.read())
                    if error.code == "wallet_not_found":
                        return None
                raise BackendError
        except ValidationError:
            raise BackendError from None
        except (ClientError, TimeoutError):
            raise BackendUnavailable from None
