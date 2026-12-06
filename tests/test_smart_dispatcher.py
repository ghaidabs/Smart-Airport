import threading

from sched.smart_dispatcher import DispatchJob, SmartDispatcher


def test_ai_orders_band_one_by_risk():
    order = []
    with SmartDispatcher(mode="AI", workers=1) as dispatcher:
        for name, risk in (("low", 0.2), ("high", 0.87), ("mid", 0.65)):
            dispatcher.submit(DispatchJob(name, "RISK_RESULT", lambda job: order.append(job.name),
                                           risk=risk, band=1))
        assert dispatcher.join(2)
    assert order == ["high", "mid", "low"]


def test_critical_band_ignores_ai_risk():
    order = []
    with SmartDispatcher(mode="AI", workers=1) as dispatcher:
        dispatcher.submit(DispatchJob("critical-low-risk", "SECURITY_ALERT",
                                      lambda job: order.append(job.name), risk=0.1, band=0))
        dispatcher.submit(DispatchJob("critical-high-risk", "RISK_RESULT",
                                      lambda job: order.append(job.name), risk=0.99, band=0))
        dispatcher.submit(DispatchJob("normal", "RISK_RESULT",
                                      lambda job: order.append(job.name), risk=1.0, band=1))
        assert dispatcher.join(2)
    assert order[:2] == ["critical-low-risk", "critical-high-risk"]


def test_default_risk_and_worker_errors_do_not_stop_dispatcher():
    done = threading.Event()

    def failing(_job):
        raise RuntimeError("expected")

    def succeeding(_job):
        done.set()

    with SmartDispatcher(mode="AI", workers=1) as dispatcher:
        failed = DispatchJob("failed", "RISK_RESULT", failing, risk=None)
        good = DispatchJob("good", "RISK_RESULT", succeeding, risk=0.5)
        dispatcher.submit(failed)
        dispatcher.submit(good)
        assert dispatcher.join(2)
    assert failed.error is not None
    assert done.is_set()
