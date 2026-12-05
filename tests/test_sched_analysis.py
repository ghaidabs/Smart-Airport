from sched.analysis import (
    EXAMPLE_A,
    EXAMPLE_B,
    EXAMPLE_C,
    edf_test,
    hyperperiod,
    rate_monotonic_bound,
    response_time_analysis,
    rm_bound_test,
    utilization,
)


def test_examples_utilization_and_hyperperiod():
    assert round(utilization(EXAMPLE_A), 2) == 0.65
    assert round(utilization(EXAMPLE_C), 2) == 0.90
    assert hyperperiod(EXAMPLE_A) == 100
    assert hyperperiod(EXAMPLE_C) == 150


def test_rm_bound_and_edf():
    assert rate_monotonic_bound(3) == rate_monotonic_bound(3)
    assert rm_bound_test(EXAMPLE_A)
    assert not rm_bound_test(EXAMPLE_C)
    assert edf_test(EXAMPLE_A)
    assert edf_test(EXAMPLE_C)


def test_response_time_analysis():
    assert response_time_analysis(EXAMPLE_A) == {
        "alert": 5,
        "normal": 15,
        "background": 40,
    }
    # En DM, la deadline courte de l'alerte doit être visible dans les données.
    assert EXAMPLE_B[0].deadline == 12
