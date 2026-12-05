"""Dispatcher à deux workers pour les jobs du nœud Décision (P5)."""

from __future__ import annotations

import heapq
import threading
import time
from dataclasses import dataclass, field
from typing import Callable, Literal

Mode = Literal["FIXED", "AI"]
JobFunction = Callable[["DispatchJob"], None]


@dataclass
class DispatchJob:
    """Travail à exécuter par le dispatcher."""

    name: str
    event_type: str
    action: JobFunction
    deadline: float | None = None
    risk: float | None = None
    band: int = 1
    sequence: int = field(default=-1, init=False)
    started_at: float | None = field(default=None, init=False)
    finished_at: float | None = field(default=None, init=False)
    error: BaseException | None = field(default=None, init=False)


class SmartDispatcher:
    """File prioritaire thread-safe avec deux workers."""

    FIXED_ORDER = {"SECURITY_ALERT": 0, "RISK_RESULT": 1, "GATE_ASSIGNED": 2,
                   "PAX_DONE": 3}

    def __init__(self, mode: Mode = "FIXED", workers: int = 2,
                 ai_timeout_s: float = 0.050) -> None:
        if mode not in ("FIXED", "AI"):
            raise ValueError("mode doit être FIXED ou AI")
        if workers < 1:
            raise ValueError("il faut au moins un worker")
        self.mode = mode
        self.ai_timeout_s = ai_timeout_s
        self._condition = threading.Condition()
        self._queue: list[tuple[tuple, int, DispatchJob]] = []
        self._sequence = 0
        self._unfinished = 0
        self._stopping = False
        self._workers = [threading.Thread(target=self._worker, name=f"dispatcher-{i}",
                                          daemon=True) for i in range(workers)]
        for worker in self._workers:
            worker.start()

    def _risk(self, job: DispatchJob) -> float:
        """Risque de secours lorsque le résultat IA est absent ou trop tardif."""

        if job.risk is None:
            return 0.5
        return max(0.0, min(1.0, float(job.risk)))

    def _key(self, job: DispatchJob) -> tuple:
        deadline = float("inf") if job.deadline is None else job.deadline
        if self.mode == "AI" and job.band == 1:
            return (1, -self._risk(job), deadline)
        # Bande 0 : jamais réordonnée par le risque IA.
        fixed = self.FIXED_ORDER.get(job.event_type, 99)
        return (job.band, fixed, deadline)

    def submit(self, job: DispatchJob) -> None:
        with self._condition:
            if self._stopping:
                raise RuntimeError("dispatcher arrêté")
            job.sequence = self._sequence
            self._sequence += 1
            heapq.heappush(self._queue, (self._key(job), job.sequence, job))
            self._unfinished += 1
            self._condition.notify()

    def _worker(self) -> None:
        while True:
            with self._condition:
                while not self._queue and not self._stopping:
                    self._condition.wait()
                if not self._queue and self._stopping:
                    return
                _, _, job = heapq.heappop(self._queue)
            job.started_at = time.perf_counter()
            try:
                job.action(job)
            except BaseException as exc:  # le worker doit rester disponible
                job.error = exc
            finally:
                job.finished_at = time.perf_counter()
                with self._condition:
                    self._unfinished -= 1
                    self._condition.notify_all()

    def join(self, timeout: float | None = None) -> bool:
        """Attend la fin des jobs soumis. Retourne False en cas de timeout."""

        end = None if timeout is None else time.monotonic() + timeout
        with self._condition:
            while self._unfinished:
                remaining = None if end is None else end - time.monotonic()
                if remaining is not None and remaining <= 0:
                    return False
                self._condition.wait(remaining)
        return True

    def shutdown(self, wait: bool = True) -> None:
        with self._condition:
            self._stopping = True
            self._condition.notify_all()
        if wait:
            for worker in self._workers:
                worker.join()

    def __enter__(self) -> "SmartDispatcher":
        return self

    def __exit__(self, *_: object) -> None:
        self.shutdown()
