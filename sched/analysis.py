"""Analyses classiques d'ordonnançabilité temps réel.

Les temps sont exprimés dans la même unité, généralement la milliseconde.
Une tâche est décrite par ``(C, P, D)`` : temps d'exécution, période et
deadline relative.
"""

from __future__ import annotations

from dataclasses import dataclass
from functools import reduce
from math import gcd


@dataclass(frozen=True, slots=True)
class Task:
    """Tâche périodique indépendante."""

    name: str
    execution: int | float
    period: int | float
    deadline: int | float | None = None

    def __post_init__(self) -> None:
        if self.execution < 0:
            raise ValueError("C doit être positif ou nul")
        if self.period <= 0:
            raise ValueError("P doit être strictement positif")
        deadline = self.period if self.deadline is None else self.deadline
        if deadline <= 0:
            raise ValueError("D doit être strictement positif")
        object.__setattr__(self, "deadline", deadline)


def utilization(tasks: list[Task]) -> float:
    """Retourne la charge totale U = somme(C/P)."""

    return sum(task.execution / task.period for task in tasks)


def rate_monotonic_bound(task_count: int) -> float:
    """Borne suffisante de Liu et Layland pour RM."""

    if task_count < 1:
        return 0.0
    return task_count * (2 ** (1 / task_count) - 1)


def rm_bound_test(tasks: list[Task]) -> bool:
    """Test suffisant RM basé sur la borne de Liu et Layland."""

    return utilization(tasks) <= rate_monotonic_bound(len(tasks))


def edf_test(tasks: list[Task]) -> bool:
    """Test de charge EDF pour des deadlines implicites (D=P)."""

    if any(task.deadline != task.period for task in tasks):
        raise ValueError("Le test U <= 1 nécessite des deadlines implicites D=P")
    return utilization(tasks) <= 1.0


def hyperperiod(tasks: list[Task]) -> int:
    """Retourne le PPCM des périodes entières."""

    if not all(float(task.period).is_integer() for task in tasks):
        raise ValueError("Les périodes doivent être entières pour calculer le PPCM")
    periods = [int(task.period) for task in tasks]
    if not periods:
        return 0

    def lcm(a: int, b: int) -> int:
        return abs(a * b) // gcd(a, b)

    return reduce(lcm, periods, 1)


def response_time(task: Task, tasks: list[Task]) -> float | None:
    """Analyse itérative du temps de réponse sous RM.

    Les tâches sont prioritaires selon leur période la plus courte. La tâche
    analysée est supposée indépendante, sans blocage ni coût de commutation.
    ``None`` signifie que l'analyse n'a pas convergé avant la deadline.
    """

    higher = [other for other in tasks if other.period < task.period]
    response = task.execution
    while True:
        next_response = task.execution + sum(
            -(-response // other.period) * other.execution for other in higher
        )
        if next_response == response:
            return response if response <= task.deadline else None
        if next_response > task.deadline:
            return None
        response = next_response


def response_time_analysis(tasks: list[Task]) -> dict[str, float | None]:
    """Calcule le temps de réponse RM de chaque tâche."""

    return {task.name: response_time(task, tasks) for task in tasks}


EXAMPLE_A = [
    Task("alert", 5, 20),
    Task("normal", 10, 50),
    Task("background", 20, 100),
]

EXAMPLE_B = [
    Task("alert", 5, 20, 12),
    Task("normal", 10, 50, 50),
    Task("background", 20, 100, 100),
]

EXAMPLE_C = [
    Task("first", 25, 50),
    Task("second", 30, 75),
]


if __name__ == "__main__":
    for label, tasks in (("A", EXAMPLE_A), ("B", EXAMPLE_B), ("C", EXAMPLE_C)):
        print(f"Jeu {label}: U={utilization(tasks):.3f}, H={hyperperiod(tasks)}")
        print(f"  RM borne: {rm_bound_test(tasks)}")
        try:
            print(f"  EDF: {edf_test(tasks)}")
        except ValueError:
            print("  EDF: non applicable (deadlines non implicites)")
        print(f"  temps de réponse RM: {response_time_analysis(tasks)}")
