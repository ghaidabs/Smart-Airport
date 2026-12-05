"""Simulateur discret, préemptif, monoprocesseur pour P5."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Literal

from .analysis import Task, hyperperiod

Policy = Literal["RM", "DM", "EDF", "FIFO"]


@dataclass
class Job:
    task: Task
    release: int
    deadline: float
    remaining: float
    sequence: int
    start: int | None = None
    finish: int | None = None

    @property
    def missed_deadline(self) -> bool:
        return self.finish is None or self.finish > self.deadline


@dataclass(frozen=True)
class Slot:
    start: int
    end: int
    task: str | None


@dataclass
class Simulation:
    policy: Policy
    duration: int
    jobs: list[Job]
    timeline: list[Slot]

    @property
    def missed_jobs(self) -> list[Job]:
        return [job for job in self.jobs if job.missed_deadline]


def _priority(job: Job, policy: Policy) -> tuple:
    if policy == "RM":
        return (job.task.period, job.sequence)
    if policy == "DM":
        return (job.task.deadline, job.sequence)
    if policy == "EDF":
        return (job.deadline, job.sequence)
    if policy == "FIFO":
        return (job.sequence,)
    raise ValueError(f"politique inconnue : {policy}")


def simulate(tasks: list[Task], policy: Policy, duration: int | None = None) -> Simulation:
    """Simule ``tasks`` sur une durée entière en millisecondes.

    Les tâches sont libérées à 0, P, 2P, etc. Une unité de temps est exécutée
    à chaque tour ; une tâche peut donc être préemptée à chaque milliseconde.
    """

    if not tasks:
        return Simulation(policy, duration or 0, [], [])
    if duration is None:
        duration = hyperperiod(tasks)
    if duration < 0:
        raise ValueError("la durée doit être positive ou nulle")
    if any(float(task.period).is_integer() and float(task.execution).is_integer()
           for task in tasks) is False:
        raise ValueError("le simulateur discret nécessite C et P entiers")

    jobs: list[Job] = []
    active: list[Job] = []
    sequence = 0
    raw_slots: list[tuple[int, str | None]] = []

    for now in range(duration):
        for task in tasks:
            if now % task.period == 0:
                job = Job(task, now, now + task.deadline, task.execution, sequence)
                jobs.append(job)
                active.append(job)
                sequence += 1

        ready = [job for job in active if job.remaining > 0]
        current = min(ready, key=lambda job: _priority(job, policy)) if ready else None
        raw_slots.append((now, current.task.name if current else None))
        if current is None:
            continue
        if current.start is None:
            current.start = now
        current.remaining -= 1
        if current.remaining <= 0:
            current.finish = now + 1

    timeline: list[Slot] = []
    for start, task_name in raw_slots:
        if timeline and timeline[-1].task == task_name and timeline[-1].end == start:
            previous = timeline[-1]
            timeline[-1] = Slot(previous.start, start + 1, task_name)
        else:
            timeline.append(Slot(start, start + 1, task_name))
    return Simulation(policy, duration, jobs, timeline)


def compare(tasks: list[Task], duration: int | None = None) -> dict[Policy, Simulation]:
    """Exécute le même jeu avec les quatre politiques."""

    return {policy: simulate(tasks, policy, duration)  # type: ignore[arg-type]
            for policy in ("RM", "DM", "EDF", "FIFO")}


if __name__ == "__main__":
    from .analysis import EXAMPLE_A, EXAMPLE_C

    for name, tasks in (("A", EXAMPLE_A), ("C", EXAMPLE_C)):
        print(f"Jeu {name}")
        for policy, result in compare(tasks).items():
            print(f"  {policy}: {len(result.missed_jobs)} deadline(s) dépassée(s)")
