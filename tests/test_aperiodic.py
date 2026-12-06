from sched.aperiodic import AperiodicJob, deferred_server, polling_server


def test_aperiodic_servers_finish_jobs():
    jobs = [AperiodicJob("a", 0, 2), AperiodicJob("b", 3, 1)]
    assert all(value is not None for value in polling_server(jobs, 2, 5).values())
    assert all(value is not None for value in deferred_server(jobs, 2, 5).values())
