"""Expérience P5 : comparaison du dispatcher FIXED et AI.

Exemple : ``python -m experiments.p5_dispatcher --runs 30``.
"""

from __future__ import annotations

import argparse
import csv
import random
import time
from pathlib import Path

from sched.smart_dispatcher import DispatchJob, SmartDispatcher


def one_run(mode: str, count: int, seed: int) -> list[float]:
    rng = random.Random(seed)
    risks = [0.87, 0.20, 0.65] + [rng.uniform(0.05, 0.95) for _ in range(max(0, count - 3))]
    observed: dict[str, float] = {}
    start = time.perf_counter()

    def make_action(name: str):
        def action(_job):
            # Durée courte et stable : on mesure surtout l'effet de la politique.
            time.sleep(0.0005)
            observed[name] = (time.perf_counter() - start) * 1000
        return action

    with SmartDispatcher(mode=mode, workers=2) as dispatcher:
        for index, risk in enumerate(risks):
            dispatcher.submit(DispatchJob(
                name=f"job-{index}", event_type="RISK_RESULT",
                action=make_action(f"job-{index}"), risk=risk, band=1,
                deadline=time.perf_counter() + 1.0,
            ))
        dispatcher.join(10)
    # La notification critique correspond à la situation à risque 0.87.
    return [observed.get("job-0", float("nan"))]


def run(runs: int, sizes: list[int], output_dir: Path) -> None:
    output_dir.mkdir(parents=True, exist_ok=True)
    rows: list[dict[str, object]] = []
    for size in sizes:
        for mode in ("FIXED", "AI"):
            for iteration in range(runs):
                for value in one_run(mode, size, 42 + iteration + size):
                    rows.append({"mode": mode, "count": size, "run": iteration,
                                 "notification_ms": value})

    csv_path = output_dir / "p5_fixed_vs_ai.csv"
    with csv_path.open("w", newline="", encoding="utf-8") as stream:
        writer = csv.DictWriter(stream, fieldnames=rows[0].keys())
        writer.writeheader()
        writer.writerows(rows)

    try:
        import matplotlib
        matplotlib.use("Agg", force=True)
        import matplotlib.pyplot as plt
        fig, ax = plt.subplots(figsize=(8, 5))
        labels, data = [], []
        for size in sizes:
            for mode in ("FIXED", "AI"):
                labels.append(f"{mode}\nN={size}")
                data.append([float(r["notification_ms"]) for r in rows
                             if r["mode"] == mode and r["count"] == size])
        ax.boxplot(data, tick_labels=labels)
        ax.set_ylabel("Temps jusqu'à notification (ms)")
        ax.set_title("P5 — FIXED contre AI")
        ax.grid(axis="y", alpha=0.25)
        fig.tight_layout()
        fig.savefig(output_dir / "p5_fixed_vs_ai.png", dpi=150)
        plt.close(fig)
    except ImportError:
        pass
    print(f"Résultats écrits dans {csv_path}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--runs", type=int, default=30)
    parser.add_argument("--output", type=Path, default=Path("experiments/results"))
    args = parser.parse_args()
    run(args.runs, [3, 10, 50], args.output)
