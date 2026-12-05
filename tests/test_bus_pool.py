"""Tests des invariants du BusPool (P4)."""

import threading

from sync.bus_pool import BusPool


def test_reservation_is_all_or_nothing_and_release_restores_capacity():
    pool = BusPool(5)

    assert pool.reserve(3)
    assert pool.available == 2
    assert not pool.reserve(3)
    assert pool.available == 2

    pool.release(3)
    assert pool.available == 5


def test_reservation_can_wait_for_a_full_group():
    pool = BusPool(2)
    assert pool.reserve(2)
    result = []
    worker = threading.Thread(target=lambda: result.append(pool.reserve(2, timeout=1)))
    worker.start()
    pool.release(2)
    worker.join(timeout=2)

    assert result == [True]
    assert pool.available == 0


def test_oversized_reservation_fails_without_partial_allocation():
    pool = BusPool(5)

    assert not pool.reserve(6)
    assert pool.available == 5


def test_release_rejects_more_than_the_pool_capacity():
    pool = BusPool(2)

    try:
        pool.release(1)
    except ValueError:
        pass
    else:
        raise AssertionError("over-release should be rejected")

    assert pool.available == 2
