"""Show a check-then-act race and the same operation protected by a lock."""

from __future__ import annotations

import threading


def run_demo(protected: bool) -> tuple[int, int]:
    """Return (successful claims, remaining tickets) for two contenders."""
    remaining = [1]
    claims = [0]
    start = threading.Barrier(3)
    checked = threading.Barrier(2)
    lock = threading.Lock()

    def contender() -> None:
        start.wait()
        if protected:
            with lock:
                if remaining[0] > 0:
                    remaining[0] -= 1
                    claims[0] += 1
            return

        saw_ticket = remaining[0] > 0
        checked.wait()  # force both contenders to check before either writes
        if saw_ticket:
            remaining[0] -= 1
            claims[0] += 1

    threads = [threading.Thread(target=contender) for _ in range(2)]
    for thread in threads:
        thread.start()
    start.wait()
    for thread in threads:
        thread.join()
    return claims[0], remaining[0]


def main() -> None:
    claims, remaining = run_demo(protected=False)
    print(f"Sans verrou : {claims} réservations, {remaining} billet(s) restant(s)")
    claims, remaining = run_demo(protected=True)
    print(f"Avec verrou : {claims} réservation(s), {remaining} billet(s) restant(s)")


if __name__ == "__main__":
    main()
