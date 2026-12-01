"""Test rapide de l'expérience race condition (P4)."""
import random

from sync.gate_manager import GateManager
from sync.race_demo import (UnsafeGateManager, count_double_assignments,
                            run_trial)


def test_count_double_assignments():
    assert count_double_assignments(["G15", "G15", "G18", None]) == 1
    assert count_double_assignments(["G15", "G15", "G15"]) == 2
    assert count_double_assignments(["G15", "G18", None]) == 0


def test_unsafe_has_conflicts_and_safe_has_none():
    rng = random.Random(42)
    unsafe = sum(count_double_assignments(run_trial(UnsafeGateManager, 2, rng))
                 for _ in range(30))
    safe = sum(count_double_assignments(run_trial(GateManager, 10, rng))
               for _ in range(30))
    assert unsafe > 0
    assert safe == 0