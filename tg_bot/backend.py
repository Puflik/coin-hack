from __future__ import annotations

from asyncio import TimeoutError
from datetime import datetime, timezone
from typing import Annotated, Any, Literal, Protocol, TypeVar

from aiohttp import ClientError, ClientSession
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, StringConstraints, ValidationError
from yarl import URL

HISTORY_LIMIT = 10
REPORTS_LIMIT = 3
REPORT_TEXT_LIMIT = 2_000
ARBITER_QUESTION_LIMIT = 1_000
REPORT_REF_LIMIT = 120
ReportTopic = Literal["reward", "order", "transfer", "other"]
CoinAmount = Annotated[int, Field(ge=-(2**63), le=2**63 - 1)]
DemoCase = Literal["missing_payment", "already_paid", "unconfirmed_participation"]
ReportId = Annotated[str, StringConstraints(pattern=r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")]
ReportStatus = Literal[
    "in_review", "awaiting_approval", "needs_review", "already_paid", "approved",
    "waiting_organizer", "waiting_member", "resolved", "rejected",
]
ModelExplanation = Annotated[str, StringConstraints(strip_whitespace=True, min_length=8, max_length=400)]
ArbiterQuestion = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=ARBITER_QUESTION_LIMIT)
]


class ReportProgram(BaseModel):
    model_config = ConfigDict(strict=True)

    id: Annotated[int, Field(ge=0)]
    title: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=160)]


class ReportPrograms(BaseModel):
    model_config = ConfigDict(strict=True)

    items: list[ReportProgram]


class Balance(BaseModel):
    model_config = ConfigDict(strict=True)

    amount: CoinAmount
    demo: bool = False


class Transaction(BaseModel):
    model_config = ConfigDict(strict=True)

    occurred_at: AwareDatetime
    amount: CoinAmount
    description: Annotated[
        str, StringConstraints(strip_whitespace=True, min_length=1, max_length=160)
    ]
    tx: Annotated[str, StringConstraints(pattern=r"^0x[a-fA-F0-9]{64}$")] | None = None
    transaction_id: str | None = None
    block: int | None = None
    event_index: int | None = None
    ref: int | None = None
    kind: str | None = None
    counterparty: Annotated[str, StringConstraints(pattern=r"^0x[a-fA-F0-9]{40}$")] | None = None
    counterparty_name: Annotated[str, StringConstraints(max_length=100)] | None = None


class History(BaseModel):
    model_config = ConfigDict(strict=True)

    items: Annotated[list[Transaction], Field(max_length=HISTORY_LIMIT)]
    demo: bool = False


class DemoReview(BaseModel):
    model_config = ConfigDict(strict=True)

    outcome: Literal["recommend_payment", "already_paid", "needs_review"]
    source: Literal["stub", "gigachat", "local", "external"]
    explanation: Annotated[str, StringConstraints(min_length=1, max_length=500)]
    model_explanation: ModelExplanation | None = None


class ReportReceipt(BaseModel):
    model_config = ConfigDict(strict=True)

    report_id: ReportId
    status: Literal["accepted"]
    demo_review: DemoReview | None = None


Advice = Literal["ask_duration", "ask_rate", "retry_checks", "check_records", "check_timesheet",
                 "check_assignment", "explain_record", "manual"]


class OrganizerAnswer(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")
    choice: Literal["matches", "minutes", "different", "manual"]
    minutes: int | None = Field(default=None, ge=0, le=44640)


class RegistrationChange(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")
    before: int = Field(ge=1, le=3)
    after: int = Field(ge=1, le=3)
    managed: bool = False


Seconds = Annotated[int, Field(ge=0, le=2**53-1)]
Timestamp = Annotated[int, Field(ge=0, le=253402282799)]


class TimeBreakdown(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")
    submitted: Seconds
    overlap: Seconds
    outside: Seconds
    capped: Seconds
    credited: Seconds
    spans: list[Annotated[list[Timestamp], Field(min_length=2, max_length=2)]] = Field(min_length=1, max_length=3)
    more: bool


class ReviewCard(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")
    report_id: ReportId
    token: str = Field(pattern=r"^[a-f0-9]{24}$")
    subject: Literal["duration", "amount"]
    title: str = Field(max_length=160)
    seconds: int = Field(gt=0)
    role: int
    managed: bool = False
    rate: int = Field(gt=0)
    amount: int = Field(gt=0)
    claim: str = Field(max_length=2000)
    clarification: str = Field(max_length=800)
    recommendation: Advice | None = None
    answer: OrganizerAnswer | None = None
    registration_change: RegistrationChange | None = None
    time_breakdown: TimeBreakdown | None = None


class ReviewInbox(BaseModel):
    model_config = ConfigDict(strict=True)
    items: list[ReviewCard] = Field(max_length=3)
    incomplete: bool = False
    more: bool


class Adjustment(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")
    kind: Literal["adjustment"]
    expected: int = Field(gt=0, le=2**53-1)
    recorded: int = Field(ge=0, le=2**53-1)


class Grounds(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")
    kind: Literal["grounds"]
    amount: int = Field(gt=0, le=2**53-1)
    count: int = Field(ge=2, le=2**53-1)


class Funding(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")
    kind: Literal["funding"]
    expected: int = Field(gt=0, le=2**53-1)
    available: int = Field(ge=0, le=2**53-1)


class PaymentRevision(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")
    kind: Literal["payment_revision"]
    amount: int = Field(gt=0, le=2**53-1)


class DocumentCard(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")
    report_id: ReportId
    title: str = Field(min_length=1, max_length=160)
    request: Adjustment | Grounds | Funding | PaymentRevision = Field(discriminator="kind")


class DocumentQueue(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")
    items: list[DocumentCard] = Field(max_length=3)
    incomplete: bool = False
    more: bool


class ReviewResult(BaseModel):
    model_config = ConfigDict(strict=True)
    recommendation: Advice


class Discrepancy(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")
    kind: Literal["amount", "multiple", "repeat", "budget"]
    expected: int | None = Field(default=None, ge=0, le=2**53-1)
    recorded: int | None = Field(default=None, ge=0, le=2**53-1)


class MinimumTime(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")
    seconds: Seconds
    required: int = Field(gt=0, le=2**53-1)


class MatchedReward(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")
    amount: int = Field(gt=0, le=2**53-1)
    tx: str = Field(pattern=r"^0x[a-fA-F0-9]{64}$")


ChoiceToken = Annotated[str, StringConstraints(pattern=r"^[a-f0-9]{24}[A-Za-z0-9_-]{24}$")]


class ReceiptChoices(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")
    receipt: ChoiceToken | None = None
    missing: ChoiceToken | None = None
    role: ChoiceToken | None = None
    amount: ChoiceToken
    duration: ChoiceToken


class JournalResult(BaseModel):
    versions: list[int]


class VenueResult(BaseModel):
    accepted: Literal[True]


VenueToken = Annotated[str, StringConstraints(pattern=r"^[a-zA-Z0-9_-]{32}$")]


class ReportSummary(BaseModel):
    model_config = ConfigDict(strict=True)

    report_id: ReportId
    status: ReportStatus
    discrepancy: Discrepancy | None = None
    matched_reward: MatchedReward | None = None
    payment_revision_mismatch: bool = False
    check_pending: bool = False
    minimum_time: MinimumTime | None = None
    clarification_received: bool = False
    choice_program: int | None = Field(default=None, ge=0)
    receipt_choices: ReceiptChoices | None = None
    selected_subject: Literal["receipt", "amount", "duration", "role", "missing"] | None = None
    venue_token: VenueToken | None = None
    venue_confirm: VenueToken | None = None
    venue_note: str | None = None
    evidence_note: str | None = None
    venue_program: int | None = Field(default=None, ge=0, le=2**53-1)
    registration_change: RegistrationChange | None = None
    time_breakdown: TimeBreakdown | None = None
    team_advice: Advice | None = None
    team_answered: bool | None = None
    question: str | None = None
    answer_by_admin: bool = False
    resolution: Annotated[str, StringConstraints(min_length=1, max_length=400)] | None = None
    calculation: Annotated[str, StringConstraints(min_length=1, max_length=240)] | None = None
    revision: str | None = None
    tx: Annotated[str, StringConstraints(pattern=r"^0x[a-fA-F0-9]{64}$")] | None = None
    amount: CoinAmount | None = None
    demo_review: DemoReview | None = None
    review: DemoReview | None = None
    topic: str | None = None
    ref: Annotated[str, StringConstraints(max_length=REPORT_REF_LIMIT)] | None = None
    text: Annotated[str, StringConstraints(max_length=REPORT_TEXT_LIMIT)] | None = None
    created_at: AwareDatetime | None = None


class LinkReceipt(BaseModel):
    model_config = ConfigDict(strict=True)

    linked: Literal[True]


class ReportList(BaseModel):
    model_config = ConfigDict(strict=True)

    items: Annotated[list[ReportSummary], Field(max_length=REPORTS_LIMIT)]
    more: bool = False
    demo: bool = False


class ArbiterContext(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")

    topic: Literal[
        "capabilities", "bot_help", "balance", "history", "operation_reason", "dispute",
        "write_request", "clarify", "out_of_scope",
    ]
    selection: Literal["latest", "oldest", "smallest", "largest"] | None = None
    amount_psh: CoinAmount | None = None
    dispute_topic: ReportTopic | None = None
    reward_subject: Literal["missing", "duration", "amount", "role"] | None = None


class ArbiterReply(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")

    answer: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=1800)]
    context: ArbiterContext | None = None


class ErrorResponse(BaseModel):
    model_config = ConfigDict(strict=True)

    code: str


class BackendError(Exception):
    """Сервер вернул неожиданный статус или ответ вне контракта."""


class ReviewUnavailable(BackendError):
    """Missing permission or stale review card."""


class BackendUnavailable(BackendError):
    """Сервис временно недоступен или ответ не пришёл вовремя."""


class BackendBusy(BackendUnavailable):
    def __init__(self, retry_after: int) -> None:
        self.retry_after = retry_after


class BackendQuotaExhausted(BackendUnavailable):
    pass


class ReportRejected(BackendError):
    """Сервер отклонил текст по правилам валидации."""


class WalletNotLinked(BackendError):
    pass


class LinkRejected(BackendError):
    def __init__(self, *, already_linked: bool = False) -> None:
        self.already_linked = already_linked


class Backend(Protocol):
    login_url: str | None

    @property
    def is_demo(self) -> bool: ...

    @property
    def has_demo_cases(self) -> bool: ...

    @property
    def is_pshik(self) -> bool: ...

    async def link_wallet(self, *, telegram_user_id: int, chat_id: int, code: str) -> LinkReceipt: ...

    async def get_balance(self, *, telegram_user_id: int) -> Balance | None: ...

    async def get_history(self, *, telegram_user_id: int) -> History | None: ...

    async def register_records(self, uid: int, items: list[dict]) -> list[int]: ...

    async def confirm_venues(self, uid: int, report_id: str, token: str) -> None: ...

    async def choose_receipt(self, *, telegram_user_id: int, token: str) -> ReportSummary: ...

    async def reply_to_case(self, *, telegram_user_id: int, report_id: str, revision: str, text: str) -> ReportSummary: ...

    async def get_report_programs(self, *, telegram_user_id: int) -> ReportPrograms: ...

    async def get_reports(
        self, *, telegram_user_id: int, reply_code: str | None = None, report_id: str | None = None,
        page: int = 0,
    ) -> ReportList: ...

    async def create_report(
        self, *, telegram_user_id: int, chat_id: int, text: str, request_id: str,
        demo_case: DemoCase | None = None, topic: ReportTopic | None = None, ref: str | None = None,
        program: int | None = None, venue: dict[str, str] | None = None, confirmedMissing: bool = False,
    ) -> ReportReceipt: ...

    async def ask_arbiter(
        self, *, telegram_user_id: int, chat_id: int, question: str, context: ArbiterContext | None,
    ) -> ArbiterReply: ...


class StubBackend:
    login_url: str | None = None
    is_demo = True
    has_demo_cases = False
    is_pshik = False

    async def link_wallet(self, *, telegram_user_id: int, chat_id: int, code: str) -> LinkReceipt:
        raise LinkRejected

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

    async def register_records(self, uid: int, items: list[dict]) -> list[int]:
        raise ReportRejected

    async def confirm_venues(self, uid: int, report_id: str, token: str) -> None:
        raise ReportRejected

    async def choose_receipt(self, *, telegram_user_id: int, token: str) -> ReportSummary:
        raise ReportRejected

    async def reply_to_case(self, *, telegram_user_id: int, report_id: str, revision: str, text: str) -> ReportSummary:
        raise ReportRejected

    async def get_report_programs(self, *, telegram_user_id: int) -> ReportPrograms:
        return ReportPrograms(items=[])

    async def get_reports(
        self, *, telegram_user_id: int, reply_code: str | None = None, report_id: str | None = None,
        page: int = 0,
    ) -> ReportList:
        return ReportList(items=[], demo=True)

    async def create_report(
        self, *, telegram_user_id: int, chat_id: int, text: str, request_id: str,
        demo_case: DemoCase | None = None, topic: ReportTopic | None = None, ref: str | None = None,
        program: int | None = None, venue: dict[str, str] | None = None, confirmedMissing: bool = False,
    ) -> ReportReceipt:
        return ReportReceipt(report_id="demo", status="accepted")

    async def ask_arbiter(
        self, *, telegram_user_id: int, chat_id: int, question: str, context: ArbiterContext | None,
    ) -> ArbiterReply:
        raise BackendUnavailable


ResponseModel = TypeVar("ResponseModel", bound=BaseModel)


class AlertBinding(BaseModel):
    binding_id: str


class Subscription(AlertBinding):
    uid: int
    subscriptions: dict[str, list[str]]


class Subscriptions(BaseModel):
    items: list[Subscription]


class HttpBackend:
    is_demo = False

    def __init__(
        self, session: ClientSession, base_url: URL, *, has_demo_cases: bool = False, is_pshik: bool = False,
        login_url: str | None = None,
    ) -> None:
        self.login_url = login_url
        self._session = session
        self._base_url = base_url
        self.has_demo_cases = has_demo_cases and not is_pshik
        self.is_pshik = is_pshik
        self.durable_alerts = is_pshik
        self.reward_cursor = is_pshik

    async def reward_page(self, uid, **query):
        return await self._request("GET", "subscriptions/rewards", History,
                                   params={"telegram_user_id":uid, **query})

    async def subscriptions(self):
        return (await self._request("GET", "subscriptions", Subscriptions)).items

    async def binding(self, uid):
        return (await self._request("GET", "subscriptions/current", AlertBinding,
                                    params={"telegram_user_id":uid})).binding_id

    async def save_alerts(self, uid, binding, state):
        await self._request("POST", "subscriptions", LinkReceipt, body={
            "telegram_user_id":uid, "chat_id":uid, "binding_id":binding, "state":state,
        })

    async def get_checks(self, *, telegram_user_id: int, page: int = 0) -> DocumentQueue:
        value = await self._request("GET", "reviews/checks", DocumentQueue,
                                    params={"telegram_user_id": telegram_user_id, "page": page})
        if value is None:
            raise ReviewUnavailable
        return value

    async def get_reviews(self, *, telegram_user_id: int, page: int = 0, answered: bool = False) -> ReviewInbox:
        value = await self._request("GET", "reviews/answered" if answered else "reviews", ReviewInbox,
                                    params={"telegram_user_id": telegram_user_id, "page": page})
        if value is None:
            raise ReviewUnavailable
        return value

    async def answer_review(self, *, telegram_user_id: int, token: str, choice: str,
                            minutes: int | None = None) -> ReviewResult:
        body = {"telegram_user_id": telegram_user_id, "chat_id": telegram_user_id, "token": token, "choice": choice}
        if minutes is not None:
            body["minutes"] = minutes
        value = await self._request("POST", "reviews/reply", ReviewResult, body=body)
        if value is None:
            raise ReviewUnavailable
        return value

    async def link_wallet(self, *, telegram_user_id: int, chat_id: int, code: str) -> LinkReceipt:
        receipt = await self._request(
            "POST", "links", LinkReceipt, body={"telegram_user_id": telegram_user_id, "chat_id": chat_id, "code": code},
        )
        if receipt is None:
            raise BackendError
        return receipt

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

    async def register_records(self, uid: int, items: list[dict]) -> list[int]:
        response = await self._request("POST", "reviews/records", JournalResult,
                                       body={"telegram_user_id": uid, "chat_id": uid, "items": items})
        if response is None or len(response.versions) != len(items):
            raise BackendError
        return response.versions

    async def confirm_venues(self, uid: int, report_id: str, token: str) -> None:
        response = await self._request("POST", "reports/venues", VenueResult,
                                       body={"telegram_user_id": uid, "chat_id": uid, "id": report_id, "token": token})
        if response is None:
            raise BackendError

    async def choose_receipt(self, *, telegram_user_id: int, token: str) -> ReportSummary:
        result = await self._request("POST", "reports/choice", ReportSummary,
                                     body={"telegram_user_id": telegram_user_id, "chat_id": telegram_user_id,
                                           "token": token})
        if result is None:
            raise BackendError
        return result

    async def reply_to_case(self, *, telegram_user_id: int, report_id: str, revision: str, text: str) -> ReportSummary:
        result = await self._request(
            "POST", "reports/reply", ReportSummary,
            body={"telegram_user_id": telegram_user_id, "chat_id": telegram_user_id,
                  "id": report_id, "revision": revision, "text": text},
        )
        if result is None:
            raise BackendError
        return result

    async def get_report_programs(self, *, telegram_user_id: int) -> ReportPrograms:
        programs = await self._request(
            "GET", "reports/programs", ReportPrograms, params={"telegram_user_id": telegram_user_id},
        )
        if programs is None:
            raise WalletNotLinked
        return programs

    async def get_reports(
        self, *, telegram_user_id: int, reply_code: str | None = None, report_id: str | None = None,
        page: int = 0,
    ) -> ReportList:
        params: dict[str, int | str] = {"telegram_user_id": telegram_user_id, "limit": REPORTS_LIMIT}
        if report_id is not None:
            params["report_id"] = report_id
        if page:
            params["page"] = page
        if reply_code is not None:
            params["reply_code"] = reply_code
        reports = await self._request("GET", "reports", ReportList, params=params)
        if reports is None:
            raise BackendError
        return reports

    async def create_report(
        self, *, telegram_user_id: int, chat_id: int, text: str, request_id: str,
        demo_case: DemoCase | None = None, topic: ReportTopic | None = None, ref: str | None = None,
        program: int | None = None, venue: dict[str, str] | None = None, confirmedMissing: bool = False,
    ) -> ReportReceipt:
        body = {"telegram_user_id": telegram_user_id, "chat_id": chat_id, "text": text}
        if confirmedMissing:
            body["confirmedMissing"] = True
        if venue is not None:
            body["venue"] = venue
        if demo_case is not None:
            body["demo_case"] = demo_case
        if topic is not None:
            body["topic"] = topic
        if ref is not None:
            body["ref"] = ref
        if program is not None:
            body["program"] = program
        receipt = await self._request(
            "POST", "reports", ReportReceipt,
            body=body,
            idempotency_key=request_id,
        )
        if receipt is None:
            raise BackendError
        return receipt

    async def ask_arbiter(
        self, *, telegram_user_id: int, chat_id: int, question: str, context: ArbiterContext | None,
    ) -> ArbiterReply:
        reply = await self._request(
            "POST", "demo/arbiter/chat", ArbiterReply,
            body={
                "telegram_user_id": telegram_user_id, "chat_id": chat_id, "question": question,
                "context": context.model_dump(exclude_none=True) if context else None,
            },
        )
        if reply is None:
            raise BackendError
        return reply

    async def _request(
        self,
        method: Literal["GET", "POST"],
        endpoint: str,
        model: type[ResponseModel],
        *,
        params: dict[str, int | str] | None = None,
        body: dict[str, Any] | None = None,
        idempotency_key: str | None = None,
    ) -> ResponseModel | None:
        url = self._base_url / "api" / "v1" / endpoint
        headers = {"Idempotency-Key": idempotency_key} if idempotency_key else None
        try:
            async with self._session.request(
                method, url, params=params, json=body, headers=headers, allow_redirects=False
            ) as response:
                status = response.status
                if endpoint in {"reviews", "reviews/reply", "reviews/answered", "reviews/checks"} and status in {403, 404, 409, 422}:
                    raise ReviewUnavailable
                if status == 429:
                    try:
                        retry_after = int(response.headers.get("Retry-After", "2"))
                    except ValueError:
                        retry_after = 2
                    raise BackendBusy(max(2, min(retry_after, 86400)))
                if status == 402:
                    raise BackendQuotaExhausted
                if status == 408 or 500 <= status <= 599:
                    raise BackendUnavailable
                expected_statuses = {200} if method == "GET" else {200, 201}
                if status in expected_statuses:
                    return model.model_validate_json(await response.read())
                if method == "POST" and status in {400, 409, 422}:
                    error = ErrorResponse.model_validate_json(await response.read())
                    if endpoint == "links" and error.code in {"invalid_code", "already_linked"}:
                        raise LinkRejected(already_linked=error.code == "already_linked")
                    if error.code == "invalid_report":
                        raise ReportRejected
                if status == 404:
                    error = ErrorResponse.model_validate_json(await response.read())
                    if error.code == "wallet_not_found":
                        if self.is_pshik:
                            raise WalletNotLinked
                        if method == "GET":
                            return None
                raise BackendError
        except ValidationError:
            raise BackendError from None
        except (ClientError, TimeoutError):
            raise BackendUnavailable from None
