"""Process a single Fastify role in bounded passes. No access to wallets or settlement."""
import argparse
import asyncio
import json
import os
import signal
from pathlib import Path
from collections import Counter

from aiohttp import ClientError, ClientSession, ClientTimeout, DummyCookieJar
from yarl import URL

from .documents import investigate, read_records


class Unavailable(Exception):
    """The result is uncertain. Re-read the queue on the next pass."""


async def process(role, invoke, *, apply=False, workers=3, stop=None):
    if role not in {"issuer", "arbiter", "auditor"} or not 1 <= workers <= 8:
        raise ValueError("Invalid role or concurrency")
    if role == "auditor":
        # A fresh audit persists a summary. Preview only reads the last completed run.
        snapshot = await invoke("get_audit_snapshot" if apply else "get_audit_history", {})
        latest = snapshot if apply else next(iter(snapshot["items"]), None)
        return {"role": role, "fresh": apply, "snapshot": latest}
    issuer = role == "issuer"
    data = await invoke("list_applications" if issuer else "list_cases", {})
    if not isinstance(data.get("items"), list):
        raise Unavailable
    items = iter(data["items"])
    stats = Counter(scanned=0, proposed=0, applied=0, deferred=0, unavailable=0)

    async def review(item):
        ref = {"report_id": item["report_id"], "revision": item["revision"]}
        if issuer:
            check = await invoke("check_eligibility", ref)
            if check.get("eligible") is not True or check.get("paid") is not False:
                return
            outcome = "recommend_payment"
        else:
            check = await invoke("get_operation", {"report_id": ref["report_id"]})
            if check.get("revision_mismatch", False) is not False:
                stats["revision_mismatches"] += 1
                return
            outcome = check.get("permitted")
            if check.get("verified") is not True or outcome not in {"already_paid", "recommend_payment"}:
                return
            if check.get("paid") is not (outcome == "already_paid"):
                return
        expected = item.get("expected")
        if type(expected) is not int or expected <= 0 or item.get("paid") is not check["paid"]:
            return
        if outcome == "already_paid" and (type(check.get("amount")) is not int or check["amount"] != expected):
            return
        if issuer and (type(check.get("expected")) is not int or check["expected"] != expected):
            return
        return {**ref, "outcome": outcome, "explanation": (
            "Начисление подтверждено квитанцией и зачислением на кошелёк."
            if outcome == "already_paid" else "Табель и резерв сверены. Выплату подтверждает оператор.")}

    async def worker():
        for item in items:
            if stop is not None and stop.is_set():
                break
            stats["scanned"] += 1
            try:
                decision = await review(item)
                if decision is None:
                    stats["deferred"] += 1
                    continue
                stats["proposed"] += 1
                if apply and not (stop is not None and stop.is_set()):
                    result = await invoke("submit_reward_proposal" if issuer else "submit_recommendation", decision)
                    target = "already_paid" if decision["outcome"] == "already_paid" else "awaiting_approval"
                    if result.get("status") != target:
                        raise Unavailable
                    stats["applied"] += 1
            except (Unavailable, ClientError, TimeoutError, ValueError, KeyError, TypeError):
                stats["unavailable"] += 1

    await asyncio.gather(*(worker() for _ in range(workers)))
    return {"role": role, **stats}


class AccessDenied(Exception):
    """Stop instead of retrying a misconfigured role or token."""


async def poll_once_or_repeat(args, invoke, stop, emit):
    delay = args.interval
    previous = None
    while not stop.is_set():
        try:
            result = await process(args.role, invoke, apply=args.apply, workers=args.workers, stop=stop)
        except (Unavailable, ClientError, TimeoutError, ValueError, KeyError, TypeError):
            if not args.interval:
                raise
            result = {"role": args.role, "unavailable": 1}
        if result != previous or result.get("applied"):
            emit(result)
            previous = result
        if not args.interval:
            return result
        # A failed write is never retried directly. Re-read the current queue after backoff.
        delay = min(delay * 2, max(120, args.interval)) if result.get("unavailable") else args.interval
        try:
            await asyncio.wait_for(stop.wait(), timeout=delay)
        except TimeoutError:
            pass
    return {}


async def run(args):
    url = URL(os.getenv("HACK_COIN_API_URL", "http://127.0.0.1:4184"))
    token = os.getenv("PSH_MCP_TOKEN", "").strip()
    if (len(token) < 32 or url.scheme not in {"http", "https"} or not url.host or url.user is not None
            or url.query_string or url.fragment or url.path != "/"):
        raise SystemExit("Проверьте HACK_COIN_API_URL и отдельный PSH_MCP_TOKEN выбранной роли.")
    async with ClientSession(timeout=ClientTimeout(total=15), cookie_jar=DummyCookieJar(),
                             headers={"Authorization": f"Bearer {token}"}) as client:
        async def invoke(name, params):
            async with client.post(url / "api/v1/agents" / args.role / "tools" / name,
                                   json=params, allow_redirects=False) as response:
                if response.status in {401, 403}:
                    raise AccessDenied
                if response.status != 200:
                    raise Unavailable
                result = await response.json()
                if not isinstance(result, dict):
                    raise Unavailable
                return result

        if getattr(args, "corrections", False):
            report = await invoke("list_corrections", {})
            print(json.dumps(report, ensure_ascii=False))
            return report
        if args.investigate:
            try:
                records = read_records(args.records)
            except (OSError, ValueError, RecursionError):
                raise SystemExit("Не удалось прочитать выгрузку. Проверьте формат и отсутствие дублей.") from None
            report = await investigate(invoke, records, args.workers,
                                       (Unavailable, ClientError, TimeoutError, ValueError, KeyError, TypeError))
            print(json.dumps(report, ensure_ascii=False))
            return report
        stop = asyncio.Event()
        if args.interval:
            try:
                asyncio.get_running_loop().add_signal_handler(signal.SIGTERM, stop.set)
            except NotImplementedError:  # Windows uses cancellation on Ctrl+C.
                pass
        return await poll_once_or_repeat(args, invoke, stop,
                                         lambda row: print(json.dumps(row, ensure_ascii=False), flush=True))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("role", choices=["arbiter", "issuer", "auditor"])
    parser.add_argument("--workers", type=int, choices=range(1, 9), default=3)
    parser.add_argument("--apply", action="store_true", help="Сохранить рекомендации или сводку проверки.")
    parser.add_argument("--interval", type=int, default=0, help="Секунды между проходами (5–3600). Без флага один проход.")
    parser.add_argument("--investigate", action="store_true", help="Проверить открытые споры без записи решений.")
    parser.add_argument("--corrections", action="store_true", help="Показать расхождения по оплаченным табелям.")
    parser.add_argument("--records", type=Path, help="Сверить локальную выгрузку документов с открытыми спорами.")
    args = parser.parse_args()
    if args.corrections and (args.role != "issuer" or args.apply or args.interval or args.investigate):
        parser.error("--corrections доступен только для одного прохода issuer без --apply.")
    if args.records and not args.investigate:
        parser.error("--records требует --investigate.")
    if args.investigate and (args.role != "arbiter" or args.apply or args.interval):
        parser.error("--investigate доступен только для одного прохода arbiter без --apply.")
    if args.interval and not 5 <= args.interval <= 3600:
        parser.error("Допустимый интервал от 5 до 3600 секунд.")
    try:
        summary = asyncio.run(run(args))
    except KeyboardInterrupt:
        raise SystemExit(130) from None
    except AccessDenied:
        raise SystemExit("Нет доступа к очереди. Проверьте роль и её ключ.") from None
    except (Unavailable, ClientError, TimeoutError, ValueError, KeyError, TypeError):
        raise SystemExit("Проверка очереди недоступна. Проверьте конфигурацию и состояние API.") from None
    if summary.get("unavailable"):
        raise SystemExit(2)
