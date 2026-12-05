"""Démonstration reproductible de l'inversion de priorité et du PIP."""

from __future__ import annotations

from dataclasses import dataclass


@dataclass
class Result:
    pip: bool
    high_unblocked_at: int
    low_finish: int
    trace: list[str]


def simulate(pip: bool) -> Result:
    """Scénario discret : L détient R, H attend R, M est indépendant."""

    remaining = {"low": 3, "medium": 4, "high": 1}
    active = {"low", "medium", "high"}
    trace = []
    high_unblocked_at = -1
    low_finish = -1
    for now in range(20):
        # H arrive à t=1 et bloque sur R détenue par L.
        high_waiting = now >= 1 and remaining["high"] > 0
        if high_waiting and pip:
            # Héritage : L prend temporairement la priorité de H.
            chosen = "low"
        elif high_waiting:
            # Sans PIP, M de priorité intermédiaire préempte L.
            chosen = "medium" if remaining["medium"] > 0 else "low"
        else:
            chosen = "low" if remaining["low"] > 0 else "medium"

        if remaining[chosen] <= 0:
            continue
        remaining[chosen] -= 1
        trace.append(f"{now}:{chosen}")
        if chosen == "low" and remaining["low"] == 0:
            low_finish = now + 1
        if chosen == "high":
            high_unblocked_at = now + 1
            break
        # H peut s'exécuter après que L a libéré R.
        if remaining["low"] == 0 and high_waiting and chosen == "low":
            remaining["high"] -= 1
            trace.append(f"{now + 1}:high")
            high_unblocked_at = now + 2
            break
    return Result(pip, high_unblocked_at, low_finish, trace)


if __name__ == "__main__":
    for pip in (False, True):
        result = simulate(pip)
        print(f"PIP={'oui' if pip else 'non'} : H débloquée à t={result.high_unblocked_at} ms")
        print("  " + " | ".join(result.trace))
