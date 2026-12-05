"""Génération de diagrammes de Gantt pour les simulations P5."""

from __future__ import annotations

from pathlib import Path

from .analysis import Task
from .simulator import Simulation, simulate


def plot_gantt(result: Simulation, tasks: list[Task], output: str | Path | None = None):
    """Trace une simulation et retourne la figure Matplotlib."""

    import matplotlib
    matplotlib.use("Agg", force=True)
    import matplotlib.pyplot as plt
    from matplotlib.patches import Patch

    colors = {task.name: f"C{index % 10}" for index, task in enumerate(tasks)}
    fig, ax = plt.subplots(figsize=(12, 3.5))
    y_positions = {task.name: len(tasks) - index for index, task in enumerate(tasks)}

    for slot in result.timeline:
        if slot.task is None:
            continue
        ax.barh(y_positions[slot.task], slot.end - slot.start, left=slot.start,
                height=0.6, color=colors[slot.task], edgecolor="black", linewidth=0.4)
        if slot.end - slot.start >= 2:
            ax.text((slot.start + slot.end) / 2, y_positions[slot.task], slot.task,
                    ha="center", va="center", fontsize=8)

    for task in tasks:
        y = y_positions[task.name]
        release = 0
        while release < result.duration:
            ax.plot(release, y + 0.38, marker="v", color="black", markersize=4)
            deadline = release + task.deadline
            if deadline <= result.duration:
                ax.axvline(deadline, color="gray", linestyle=":", linewidth=0.5)
            release += task.period

    for job in result.missed_jobs:
        x = job.finish if job.finish is not None else result.duration
        ax.scatter(x, y_positions[job.task.name], color="red", marker="x", s=60,
                   zorder=5, label="deadline dépassée")

    handles = [Patch(color=colors[task.name], label=task.name) for task in tasks]
    if result.missed_jobs:
        handles.append(plt.Line2D([], [], color="red", marker="x", linestyle="None",
                                  label="deadline dépassée"))
    ax.legend(handles=handles, loc="upper right", ncol=max(1, min(4, len(handles))))
    ax.set_yticks(list(y_positions.values()), list(y_positions.keys()))
    ax.set_xlabel("Temps (ms)")
    ax.set_title(f"Gantt — politique {result.policy}")
    ax.set_xlim(0, result.duration)
    ax.grid(axis="x", alpha=0.25)
    fig.tight_layout()
    if output is not None:
        path = Path(output)
        path.parent.mkdir(parents=True, exist_ok=True)
        fig.savefig(path, dpi=150)
    return fig


def save_all_policies(tasks: list[Task], output_dir: str | Path,
                      duration: int | None = None) -> list[Path]:
    """Génère un fichier PNG pour RM, DM, EDF et FIFO."""

    output = Path(output_dir)
    output.mkdir(parents=True, exist_ok=True)
    paths = []
    for policy in ("RM", "DM", "EDF", "FIFO"):
        result = simulate(tasks, policy, duration)
        path = output / f"gantt_{policy.lower()}.png"
        fig = plot_gantt(result, tasks, path)
        import matplotlib.pyplot as plt
        plt.close(fig)
        paths.append(path)
    return paths


if __name__ == "__main__":
    from .analysis import EXAMPLE_A
    save_all_policies(EXAMPLE_A, "experiments/results")
