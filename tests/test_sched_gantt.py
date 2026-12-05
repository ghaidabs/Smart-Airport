from sched.analysis import EXAMPLE_A
from sched.gantt import plot_gantt
from sched.simulator import simulate


def test_gantt_is_saved(tmp_path):
    output = tmp_path / "gantt.png"
    figure = plot_gantt(simulate(EXAMPLE_A, "RM"), EXAMPLE_A, output)
    assert output.exists()
    assert output.stat().st_size > 0
    figure.clear()
