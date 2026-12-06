from sched.analysis import EXAMPLE_A, EXAMPLE_C, Task
from sched.simulator import compare, simulate


def test_rm_executes_all_jobs_of_example_a():
    result = simulate(EXAMPLE_A, "RM")
    assert not result.missed_jobs
    assert result.timeline[0].task == "alert"
    assert result.timeline[-1].end == 100


def test_edf_succeeds_on_example_c_but_rm_does_not():
    results = compare(EXAMPLE_C)
    assert not results["EDF"].missed_jobs
    assert results["RM"].missed_jobs


def test_preemption_is_visible():
    tasks = [Task("slow", 4, 10), Task("fast", 1, 3)]
    result = simulate(tasks, "RM", duration=6)
    assert [(slot.start, slot.end, slot.task) for slot in result.timeline] == [
        (0, 1, "fast"), (1, 3, "slow"), (3, 4, "fast"), (4, 6, "slow")
    ]
