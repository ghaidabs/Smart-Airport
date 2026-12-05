from experiments.p5_priority_inversion import simulate


def test_priority_inheritance_reduces_blocking():
    without_pip = simulate(False)
    with_pip = simulate(True)
    assert with_pip.high_unblocked_at < without_pip.high_unblocked_at
    assert with_pip.low_finish < without_pip.low_finish
