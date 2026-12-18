import asyncio
import math
import time
from contextlib import asynccontextmanager
from datetime import timezone
from email.utils import parsedate_to_datetime
from typing import AsyncIterator


class ModelBusy(Exception):
    def __init__(self, retry_after: int = 2) -> None:
        self.retry_after = retry_after


class ModelQuotaExhausted(Exception):
    pass


def retry_after_seconds(header: str | None) -> float:
    if not header:
        return 2
    try:
        seconds = float(header)
    except ValueError:
        try:
            target = parsedate_to_datetime(header)
            if target.tzinfo is None:
                target = target.replace(tzinfo=timezone.utc)
            seconds = target.timestamp() - time.time()
        except (ValueError, TypeError, OverflowError, OSError):
            return 2
    return min(86400, max(1, seconds)) if math.isfinite(seconds) else 2


class ModelQueue:
    """Bounds waiting calls and starts for one model client in this process."""

    def __init__(
        self, *, concurrency: int = 1, queue_size: int = 16, wait_seconds: float = 5,
        requests_per_minute: int = 0,
    ) -> None:
        self._concurrency = concurrency
        self._requests_per_minute = requests_per_minute
        self._active = 0
        self._peak = 0
        self._started = 0
        self._slots = asyncio.Semaphore(concurrency)
        self._capacity = concurrency + queue_size
        self._wait_seconds = wait_seconds
        self._interval = 60 / requests_per_minute if requests_per_minute else 0
        self._admitted = 0
        self._next_start = 0.0
        self._pause_until = 0.0

    def metrics(self) -> dict[str, int]:
        return {"active": self._active, "waiting": self._admitted - self._active,
                "peak": self._peak, "started": self._started}

    def status(self) -> dict[str, int]:
        return {**self.metrics(), "concurrency": self._concurrency,
                "queue_size": self._capacity - self._concurrency,
                "requests_per_minute": self._requests_per_minute,
                "cooldown_seconds": max(0, math.ceil(max(self._pause_until, self._next_start) - time.monotonic()))}

    def pause(self, seconds: float) -> None:
        self._pause_until = max(self._pause_until, time.monotonic() + seconds)

    def busy(self) -> ModelBusy:
        return ModelBusy(max(2, math.ceil(max(self._pause_until, self._next_start) - time.monotonic())))

    @asynccontextmanager
    async def slot(self, *, wait: bool = True) -> AsyncIterator[None]:
        if self._admitted >= self._capacity or (
            not wait and (self._slots.locked() or max(self._pause_until, self._next_start) > time.monotonic())
        ):
            raise self.busy()
        deadline = time.monotonic() + self._wait_seconds
        self._admitted += 1
        acquired = False

        async def acquire() -> None:
            nonlocal acquired
            await self._slots.acquire()
            acquired = True

        try:
            if self._slots.locked():
                try:
                    await asyncio.wait_for(acquire(), self._wait_seconds)
                except asyncio.TimeoutError:
                    raise self.busy() from None
            else:
                await acquire()
            while True:
                now = time.monotonic()
                delay = max(self._pause_until, self._next_start) - now
                if delay <= 0:
                    self._next_start = now + self._interval
                    break
                if not wait or now + delay >= deadline:
                    raise self.busy()
                await asyncio.sleep(delay)
            self._started += 1
            self._active += 1
            self._peak = max(self._peak, self._active)
            try:
                yield
            finally:
                self._active -= 1
        finally:
            if acquired:
                self._slots.release()
            self._admitted -= 1
