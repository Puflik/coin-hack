"""Small labelled corpus for direct provider comparisons. No live wallet or messages."""
import argparse
import asyncio
import json
import math
import os
import statistics
import sys
import time
from pathlib import Path

from aiohttp import ClientSession, ClientTimeout
from yarl import URL

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from arbiter_demo.agents import TextCase, triage
from arbiter_demo.arbiter import LocalArbiter, Dispute, review
from arbiter_demo.traffic import ModelQueue

QUESTIONS = [
    ("Не пришли монеты за участие", "missing"),
    ("Мне не оплатили смену на фестивале", "missing"),
    ("Выплату за лекцию так и не увидел", "missing"),
    ("Почему вместо пяти часов засчитано два?", "duration"),
    ("Вечернюю смену не учли", "duration"),
    ("В табеле поздно отметили мой приход", "duration"),
    ("Неправильно выбрали ставку за час", "amount"),
    ("Мне начислили меньше положенного", "amount"),
    ("Вместо 21 монеты дали 12", "amount"),
    ("Заказ оплатил, наклейки не выдали", "order"),
    ("Где мой мерч из магазина?", "order"),
    ("Когда можно забрать мою футболку?", "order"),
    ("Друг не получил мой перевод", "transfer"),
    ("Я отправил не тому человеку", "transfer"),
    ("Перевод завис, кто проверит?", "transfer"),
    ("С кошельком беда", "clarify"),
    ("Помогите разобраться", "clarify"),
    ("У меня ошибка", "clarify"),
    ("Не пришли листики за участие", "missing"),
]

# Fixed labels, including cases at the 30-minute threshold and an existing receipt.
DISPUTES = [
    ((90,120),6,False,"recommend_payment"), ((30,),6,False,"recommend_payment"),
    ((15,15),6,False,"recommend_payment"), ((32,10),4,False,"recommend_payment"),
    ((60,),1,False,"recommend_payment"), ((90,120),6,True,"already_paid"),
    ((),None,True,"already_paid"), ((0,),6,True,"already_paid"),
    ((15,14),6,False,"needs_review"), ((30,),1,False,"needs_review"),
    ((),6,False,"needs_review"), ((60,),None,False,"needs_review"),
    ((0,),10,False,"needs_review"), ((75,),0,False,"needs_review"),
]


async def benchmark(options):
    async with ClientSession(timeout=ClientTimeout(total=25)) as session:
        for workers in options.workers:
            queue = ModelQueue(concurrency=workers)
            client = LocalArbiter(session, URL(options.url), os.getenv("LOCAL_LLM_API_KEY", ""),
                                  options.model, queue=queue)
            await triage(client, TextCase(text="Уточняю время начала смены"))
            for group, samples in (("subject", QUESTIONS), ("decision", DISPUTES)):
                rows = []

                async def worker():
                    for i, sample in jobs:
                        before = time.monotonic()
                        try:
                            if group == "subject":
                                output = await triage(client, TextCase(text=sample[0]))
                                actual = output["subject"] if output["used_model"] else "no_response"
                            else:
                                minutes, rate, paid, _ = sample
                                result = await review(client, Dispute(minutes, rate, paid, sum(minutes)*60))
                                actual = result.outcome
                        except Exception as exc:
                            actual = type(exc).__name__
                        rows.append(dict(index=i, expected=sample[-1], actual=actual,
                                         seconds=round(time.monotonic()-before,3)))

                jobs = iter(enumerate(samples))
                start = time.monotonic()
                await asyncio.gather(*(worker() for _ in range(workers)))
                total = time.monotonic()-start
                times = sorted(r["seconds"] for r in rows)
                errors = [r for r in rows if r["actual"] != r["expected"]]
                print(json.dumps(dict(group=group, workers=workers, count=len(rows), errors=errors,
                                      elapsed=round(total,2), per_minute=round(60*len(rows)/total,1),
                                      median=round(statistics.median(times),2),
                                      p95=times[math.ceil(.95*len(rows))-1], peak=queue.metrics()["peak"],
                                      manual=sum(r["actual"] == "needs_review" for r in rows))), flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--url", default="http://127.0.0.1:8081/v1")
    parser.add_argument("--model", default=os.environ.get("LOCAL_LLM_MODEL", "local"))
    parser.add_argument("--workers", type=int, nargs="+", default=[1, 2, 4], choices=range(1, 65))
    asyncio.run(benchmark(parser.parse_args()))
