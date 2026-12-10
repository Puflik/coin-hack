"""Wire formats accepted and returned by the standalone demo service."""
from typing import Annotated, Literal

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, StringConstraints

HISTORY_LIMIT = 10
REPORTS_LIMIT = 3
REPORT_TEXT_LIMIT = 2_000
ARBITER_QUESTION_LIMIT = 1_000
CoinAmount = Annotated[int, Field(ge=-(2**63), le=2**63 - 1)]
DemoCase = Literal["missing_payment", "already_paid", "unconfirmed_participation"]
ReportId = Annotated[str, StringConstraints(pattern=r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")]
ReportStatus = Literal["in_review", "awaiting_approval", "needs_review", "already_paid", "approved"]
ModelExplanation = Annotated[str, StringConstraints(strip_whitespace=True, min_length=8, max_length=400)]
ArbiterQuestion = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=ARBITER_QUESTION_LIMIT)
]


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


class History(BaseModel):
    model_config = ConfigDict(strict=True)

    items: Annotated[list[Transaction], Field(max_length=HISTORY_LIMIT)]
    demo: bool = False


class DemoReview(BaseModel):
    model_config = ConfigDict(strict=True)

    outcome: Literal["recommend_payment", "already_paid", "needs_review"]
    source: Literal["stub", "gigachat"]
    explanation: Annotated[str, StringConstraints(min_length=1, max_length=500)]
    model_explanation: ModelExplanation | None = None


class ReportReceipt(BaseModel):
    model_config = ConfigDict(strict=True)

    report_id: ReportId
    status: Literal["accepted"]
    demo_review: DemoReview | None = None


class ReportSummary(BaseModel):
    model_config = ConfigDict(strict=True)

    report_id: ReportId
    status: ReportStatus
    amount: CoinAmount | None = None
    demo_review: DemoReview | None = None


class ReportList(BaseModel):
    model_config = ConfigDict(strict=True)

    items: Annotated[list[ReportSummary], Field(max_length=REPORTS_LIMIT)]
    demo: bool = False


class ArbiterContext(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")

    topic: Literal[
        "capabilities", "bot_help", "balance", "history", "operation_reason", "dispute",
        "write_request", "clarify", "out_of_scope",
    ]
    selection: Literal["latest", "oldest", "smallest", "largest"] | None = None
    amount_psh: CoinAmount | None = None


class ArbiterReply(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")

    answer: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=1800)]
    context: ArbiterContext | None = None


BOT_GUIDE = (
    "«Баланс» показывает текущие PSH, а «История» — список операций. "
    "Чтобы проверить начисление, нажмите «Подать обращение» и опишите ситуацию. "
    "Статус появится в «Моих обращениях». Кнопка «Отмена» возвращает в главное меню."
)
