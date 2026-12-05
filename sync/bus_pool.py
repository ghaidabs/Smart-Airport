"""Thread-safe pool of buses with all-or-nothing reservations."""

from __future__ import annotations

import threading
import time


class BusPool:
    """A fixed-size pool; each reservation gets the full requested bus count."""

    def __init__(self, capacity: int = 5) -> None:
        if capacity < 0:
            raise ValueError("capacity must be >= 0")
        self._capacity = capacity
        self._available = capacity
        self._condition = threading.Condition()

    def reserve(self, count: int, timeout: float | None = 0.0) -> bool:
        """Reserve ``count`` buses atomically, waiting at most ``timeout`` seconds."""
        if count < 0:
            raise ValueError("count must be >= 0")
        if count == 0:
            return True
        if count > self._capacity:
            return False

        deadline = None if timeout is None else time.monotonic() + max(0.0, timeout)
        with self._condition:
            while self._available < count:
                if deadline is None:
                    self._condition.wait()
                    continue
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    return False
                self._condition.wait(remaining)
            self._available -= count
            return True

    def release(self, count: int) -> None:
        """Return reserved buses to the pool."""
        if count < 0:
            raise ValueError("count must be >= 0")
        with self._condition:
            if self._available + count > self._capacity:
                raise ValueError("released more buses than were reserved")
            self._available += count
            self._condition.notify_all()

    @property
    def available(self) -> int:
        with self._condition:
            return self._available
