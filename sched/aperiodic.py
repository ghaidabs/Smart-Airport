"""Serveurs simples pour traiter des tâches apériodiques."""

from __future__ import annotations

from collections import deque
from dataclasses import dataclass


@dataclass(frozen=True)
class AperiodicJob:
    name: str
    arrival: int
    execution: int


def polling_server(jobs: list[AperiodicJob], budget: int, period: int) -> dict[str, int | None]:
    """Retourne le temps de fin avec un budget renouvelé à chaque période."""

    pending = deque(sorted(jobs, key=lambda job: (job.arrival, job.name)))
    finish: dict[str, int | None] = {job.name: None for job in jobs}
    remaining: AperiodicJob | None = None
    left = 0
    for now in range(0, max([job.arrival for job in jobs], default=0) + 10_000):
        if now % period == 0:
            left = budget
        if remaining is None and pending and pending[0].arrival <= now:
            remaining = pending.popleft()
        if remaining is not None and left:
            left -= 1
            remaining = AperiodicJob(remaining.name, remaining.arrival, remaining.execution - 1)
            if remaining.execution == 0:
                finish[remaining.name] = now + 1
                remaining = None
        if all(value is not None for value in finish.values()):
            break
    return finish


def deferred_server(jobs: list[AperiodicJob], budget: int, period: int) -> dict[str, int | None]:
    """Version différée : le budget est conservé jusqu'à l'arrivée d'un job."""

    pending = deque(sorted(jobs, key=lambda job: (job.arrival, job.name)))
    finish: dict[str, int | None] = {job.name: None for job in jobs}
    remaining: AperiodicJob | None = None
    left = 0
    for now in range(0, max([job.arrival for job in jobs], default=0) + 10_000):
        if now % period == 0:
            left = budget
        if remaining is None and pending and pending[0].arrival <= now:
            remaining = pending.popleft()
        if remaining is not None and left:
            left -= 1
            remaining = AperiodicJob(remaining.name, remaining.arrival, remaining.execution - 1)
            if remaining.execution == 0:
                finish[remaining.name] = now + 1
                remaining = None
        if all(value is not None for value in finish.values()):
            break
    return finish
