from __future__ import annotations

import csv
import random
import threading
import time
from collections import Counter
from pathlib import Path
from typing import Callable, Optional

from common import config
from sync.gate_manager import FREE, OCCUPIED, UNAVAILABLE, GateManager

SEED = 42
WINDOW_S = 0.001  # fenêtre de conflit entre le test et la mise à jour
RESULTS_DIR = Path(__file__).resolve().parent.parent / "experiments" / "results"


class UnsafeGateManager:
    """Version NON protégée : sert uniquement à montrer le bug."""

    def __init__(self, gates: tuple[str, ...] = config.GATES) -> None:
        self._state = {g: FREE for g in gates}
        self._flight: dict[str, Optional[str]] = {g: None for g in gates}

    def reserve(self, flight: str, near_gate: Optional[str] = None,
                timeout: float = 0.0) -> Optional[str]:
        # 1) TEST : quelles portes sont libres ?
        free = [g for g, s in self._state.items() if s == FREE]
        if not free:
            return None
        gate = (min(free) if near_gate is None else
                min(free, key=lambda g: (config.gate_distance(g, near_gate), g)))
        time.sleep(WINDOW_S)  # un autre thread passe ici : il voit la même porte libre
        # 2) MISE À JOUR : trop tard, la porte a peut-être déjà été donnée.
        self._state[gate] = OCCUPIED
        self._flight[gate] = flight
        return gate

    def set_unavailable(self, gate: str) -> None:
        self._state[gate] = UNAVAILABLE


def count_double_assignments(results: list[Optional[str]]) -> int:
    """Nombre d'attributions en trop : une porte donnée k fois compte k-1."""
    return sum(c - 1 for c in Counter(g for g in results if g).values() if c > 1)


def run_trial(factory: Callable[[], object], n_threads: int,
              rng: random.Random) -> list[Optional[str]]:
    """Un essai : n threads demandent une porte exactement en même temps."""
    manager = factory()
    barrier = threading.Barrier(n_threads)
    results: list[Optional[str]] = [None] * n_threads

    def worker(i: int) -> None:
        barrier.wait()  # tous partent ensemble
        results[i] = manager.reserve(f"F{i}", near_gate="G03", timeout=0.0)

    order = list(range(n_threads))
    rng.shuffle(order)
    threads = [threading.Thread(target=worker, args=(i,)) for i in order]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    return results


def run_experiment(trials: int = 1000, thread_counts: tuple[int, ...] = (2, 10)
                   ) -> list[dict]:
    """Toutes les configurations ; renvoie une ligne de résultats par configuration."""
    rng = random.Random(SEED)
    rows = []
    for n in thread_counts:
        for name, factory in (("sans_synchro", UnsafeGateManager),
                              ("avec_synchro", GateManager)):
            with_conflict = doubles = 0
            for _ in range(trials):
                d = count_double_assignments(run_trial(factory, n, rng))
                doubles += d
                with_conflict += d > 0
            rows.append({"version": name, "threads": n, "essais": trials,
                         "essais_avec_conflit": with_conflict,
                         "doubles_attributions": doubles,
                         "taux_conflit_pct": round(100 * with_conflict / trials, 1)})
    return rows


def tu701_tu702_demo(max_attempts: int = 50) -> dict:
    """Cas du guide : G12 en panne, TU701 et TU702 demandent une porte ensemble."""
    rng = random.Random(SEED)

    def unsafe():
        m = UnsafeGateManager()
        m.set_unavailable("G12")
        return m

    def safe():
        m = GateManager()
        m.set_unavailable("G12")
        return m

    out = {}
    for name, factory in (("sans_synchro", unsafe), ("avec_synchro", safe)):
        for attempt in range(1, max_attempts + 1):
            res = run_trial(factory, 2, rng)  # res[0]=F0 (TU701), res[1]=F1 (TU702)
            if name == "avec_synchro" or res[0] == res[1]:
                break
        out[name] = {"TU701": res[0], "TU702": res[1], "tentatives": attempt}
    return out


def write_csv(rows: list[dict], path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=list(rows[0]))
        w.writeheader()
        w.writerows(rows)


def plot(rows: list[dict], path: Path) -> None:
    """Graphique « conflits sans et avec synchronisation »."""
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    counts = sorted({r["threads"] for r in rows})
    width = 0.35
    fig, ax = plt.subplots(figsize=(6, 4))
    for k, (version, label, color) in enumerate((
            ("sans_synchro", "Sans synchronisation", "#c0392b"),
            ("avec_synchro", "Avec sémaphore + mutex", "#27ae60"))):
        vals = [next(r["taux_conflit_pct"] for r in rows
                     if r["threads"] == n and r["version"] == version) for n in counts]
        xs = [i + (k - 0.5) * width for i in range(len(counts))]
        bars = ax.bar(xs, vals, width, label=label, color=color)
        for b, v in zip(bars, vals):
            ax.text(b.get_x() + b.get_width() / 2, v + 1, f"{v:g} %", ha="center")
    ax.set_xticks(range(len(counts)))
    ax.set_xticklabels([f"{n} threads" for n in counts])
    ax.set_ylabel("Essais avec double attribution (%)")
    ax.set_ylim(0, 115)
    ax.set_title(f"Race condition sur les portes ({rows[0]['essais']} essais)")
    ax.legend(loc="upper center", bbox_to_anchor=(0.5, -0.1), ncol=2, frameon=False)
    fig.tight_layout()
    path.parent.mkdir(parents=True, exist_ok=True)
    fig.savefig(path, dpi=150)
    plt.close(fig)


def main(trials: int = 1000, out_dir: Path = RESULTS_DIR) -> list[dict]:
    rows = run_experiment(trials)
    write_csv(rows, out_dir / "race_conflicts.csv")
    plot(rows, out_dir / "race_conflicts.png")
    print(f"{'version':<14}{'threads':>8}{'essais':>8}{'conflits':>10}{'doubles':>9}{'taux':>8}")
    for r in rows:
        print(f"{r['version']:<14}{r['threads']:>8}{r['essais']:>8}"
              f"{r['essais_avec_conflit']:>10}{r['doubles_attributions']:>9}"
              f"{r['taux_conflit_pct']:>7}%")
    print("\nCas TU701 / TU702 (G12 indisponible) :")
    for name, r in tu701_tu702_demo().items():
        print(f"  {name:<13} TU701 -> {r['TU701']}   TU702 -> {r['TU702']}"
              f"   (essai n°{r['tentatives']})")
    print(f"\nFichiers écrits dans {out_dir}")
    return rows


if __name__ == "__main__":
    main()