"""Courbe du taux de deadlines dépassées selon la charge U."""

from __future__ import annotations

import csv
from pathlib import Path

from sched.analysis import Task
from sched.simulator import simulate


def run(output_dir: str | Path = "experiments/results") -> Path:
    output = Path(output_dir)
    output.mkdir(parents=True, exist_ok=True)
    rows = []
    for scale in [0.5, 0.6, 0.7, 0.8, 0.9, 1.0, 1.1, 1.2]:
        tasks = [Task("t1", round(5 * scale), 20), Task("t2", round(10 * scale), 50),
                 Task("t3", round(20 * scale), 100)]
        for policy in ("RM", "EDF"):
            result = simulate(tasks, policy)
            rate = len(result.missed_jobs) / len(result.jobs) if result.jobs else 0
            rows.append({"u_target": scale, "policy": policy, "miss_rate": rate})
    path = output / "p5_overload.csv"
    with path.open("w", newline="", encoding="utf-8") as stream:
        writer = csv.DictWriter(stream, fieldnames=rows[0])
        writer.writeheader()
        writer.writerows(rows)
    return path


if __name__ == "__main__":
    print(run())
