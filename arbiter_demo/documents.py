"""Read-only comparison with an optional export from the organizer.

An export is an assertion, not an authenticated payout, reversal or funding source.
Only the arbiter's read tools are needed. Never copy free text into the output.
"""
import asyncio
import json
from pathlib import Path
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, TypeAdapter, model_validator

CaseId = Annotated[str, Field(pattern=r"^[a-zA-Z0-9._-]{1,64}$")]
Digest = Annotated[str, Field(pattern=r"^[a-f0-9]{64}$")]
Reference = Annotated[str, Field(pattern=r"^[a-f0-9]{24}$")]
Amount = Annotated[int, Field(ge=0, le=2**53 - 1)]


class Strict(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")


class Binding(Strict):
    report_id: CaseId
    revision: Digest
    bundle_id: Digest


class Adjustment(Binding):
    kind: Literal["adjustment"]
    document: CaseId
    transaction: Reference
    before: Amount
    after: Amount


class Basis(Strict):
    transaction: Reference
    document: CaseId
    reversal: CaseId | None = None


class Grounds(Binding):
    kind: Literal["grounds"]
    entries: list[Basis] = Field(min_length=2, max_length=100)

    @model_validator(mode="after")
    def unique(self):
        if len({item.transaction for item in self.entries}) != len(self.entries):
            raise ValueError("Duplicate transaction")
        return self


class Funding(Binding):
    kind: Literal["funding"]
    document: CaseId
    additional: Amount = Field(gt=0)


Record = Annotated[Adjustment | Grounds | Funding, Field(discriminator="kind")]


def read_records(path: Path | None):
    if path is None:
        return {}

    def unique_keys(pairs):
        row = dict(pairs)
        if len(row) != len(pairs):
            raise ValueError("Duplicate field")
        return row

    with path.open("rb") as source:
        raw = source.read(1_048_577)
    if len(raw) > 1_048_576:
        raise ValueError("Oversize document export")
    records = TypeAdapter(list[Record]).validate_python(json.loads(raw, object_pairs_hook=unique_keys))
    by_case = {item.report_id: item for item in records}
    if len(records) != len(by_case):
        raise ValueError("Ambiguous records for one case")
    return by_case


class Row(Strict):
    id: Reference
    seconds: int = Field(gt=0)
    amount: Amount


def request_for(facts):
    """Only request documents for one isolated mismatch in a coherent snapshot."""
    flags = facts.get("flags")
    revision = flags == [] and facts.get("next") == "verify_payment_revision"
    if not revision and flags not in (["amount_conflict"], ["distinct_transactions"], ["budget_shortfall"]):
        return None
    budget, payments = facts["budget"], facts["payments"]
    if (budget.get("reconciled") is not True or budget["publication"]["status"] not in {"seed", "matched"}
            or payments["credits"]["status"] != "matched" or facts["attendance"]["signed_intervals"] is not True):
        return None
    expected = TypeAdapter(Amount).validate_python(facts["expected"], strict=True)
    rows = TypeAdapter(list[Row]).validate_python(payments["rows"])
    ids = sorted(row.id for row in rows)
    if not expected or len(set(ids)) != len(rows) or payments["credits"]["count"] != len(rows):
        return None
    if any(row.seconds != facts["attendance"]["seconds"] for row in rows):
        return None
    if (revision and payments.get("confirmed") is True and payments.get("revision_mismatch") is True
            and len(rows) == 1 and rows[0].amount == expected):
        return dict(kind="payment_revision", amount=expected)
    if flags == ["amount_conflict"] and len(rows) == 1 and rows[0].amount != expected:
        if facts.get("expectedMinusRecorded") == expected - rows[0].amount:
            return dict(kind="adjustment", transaction=ids[0], before=expected, after=rows[0].amount)
    if flags == ["distinct_transactions"] and len(rows) > 1 and all(row.amount == expected for row in rows):
        return dict(kind="grounds", transactions=ids, amount=expected)
    if flags == ["budget_shortfall"] and not rows and budget.get("open") is True:
        available = TypeAdapter(Amount).validate_python(budget["available"], strict=True)
        if expected > available and budget.get("shortfall") == expected - available:
            return dict(kind="funding", available=available, shortfall=expected - available)
    return None


def compare(binding, request, record):
    # This is an operator action. No document can refresh the verified revision.
    if request and request["kind"] == "payment_revision":
        return "reconfirm_required"
    if record is None:
        return "missing" if request else "not_requested"
    if record.revision != binding.revision or record.bundle_id != binding.bundle_id or record.report_id != binding.report_id:
        return "stale"
    if not request or record.kind != request["kind"]:
        return "conflict"
    if isinstance(record, Adjustment):
        valid = all(getattr(record, key) == request[key] for key in ("before", "after", "transaction"))
        return "adjustment_consistent" if valid else "conflict"
    if isinstance(record, Funding):
        return "funding_claimed" if record.additional >= request["shortfall"] else "insufficient"
    if sorted(row.transaction for row in record.entries) != request["transactions"]:
        return "conflict"
    active = [row.document for row in record.entries if row.reversal is None]
    reversals = [row.reversal for row in record.entries if row.reversal is not None]
    if (not active or len(set(active)) != len(active) or len(set(reversals)) != len(reversals)
            or set(reversals).intersection(row.document for row in record.entries)):
        return "conflict"
    return "reversal_claimed" if reversals else "separate_grounds_claimed"


async def investigate(invoke, records, workers, transient):
    """Never use export identifiers as API arguments. Read only the server's own queue."""
    queue = await invoke("list_investigations", {})
    items = iter(queue["items"])
    result = []
    seen = set()

    async def worker():
        for item in items:
            try:
                ref = {"report_id": item["report_id"], "revision": item["revision"]}
                bundle = await invoke("get_case_audit", ref)
                binding = Binding(**{key: bundle[key] for key in Binding.model_fields})
                if binding.report_id != ref["report_id"] or binding.revision != ref["revision"]:
                    raise ValueError("Wrong snapshot")
                facts = bundle["findings"]
                request = request_for(facts)
                status = compare(binding, request, records.get(binding.report_id))
                seen.add(binding.report_id)
                result.append({**binding.model_dump(), "request": request, "comparison": status})
            except transient:
                result.append({"comparison": "unavailable"})

    await asyncio.gather(*(worker() for _ in range(workers)))
    return {"role": "arbiter", "read_only": True, "outside_queue": len(records.keys() - seen),
            "unavailable": sum(row["comparison"] == "unavailable" for row in result),
            "items": sorted(result, key=lambda row: row.get("report_id", ""))}
