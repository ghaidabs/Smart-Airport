"""Tests du serveur de la visualisation 3D (lecture des journaux, injecteur filtré)."""

from __future__ import annotations

import os
import signal
import subprocess
import time

import pytest

from viz.server import LogFollower, run_inject

HEADER = "ts_ns,node,thread,corr_id,event,detail\n"


def test_follower_reads_incrementally_and_waits_for_full_lines(tmp_path):
    log = tmp_path / "flight.csv"
    log.write_text(HEADER + "1,flight,main,evt-1,SEND,FLIGHT_DELAY injector->flight id=a\n", encoding="utf-8")
    f = LogFollower(tmp_path)
    first = f.since(0, 0)
    assert [r["ts"] for r in first["rows"]] == [1]

    # Ligne en cours d'écriture : ignorée tant qu'elle n'est pas terminée.
    with open(log, "a", encoding="utf-8") as h:
        h.write('2,flight,main,evt-1,DECISION,"{""flight"":""TU701""}"')
    assert f.since(first["epoch"], first["cursor"])["rows"] == []
    with open(log, "a", encoding="utf-8") as h:
        h.write("\n")
    rows = f.since(first["epoch"], first["cursor"])["rows"]
    assert rows[0]["detail"] == '{"flight":"TU701"}'


def test_follower_resets_when_logs_are_cleared(tmp_path):
    log = tmp_path / "ai.csv"
    log.write_text(HEADER + "1,ai,main,,LISTEN,x\n2,ai,main,,LISTEN,y\n", encoding="utf-8")
    f = LogFollower(tmp_path)
    old = f.since(0, 0)
    log.write_text(HEADER + "3,ai,main,,LISTEN,z\n", encoding="utf-8")  # run_all relancé
    new = f.since(old["epoch"], old["cursor"])
    assert new["epoch"] != old["epoch"]
    assert [r["ts"] for r in new["rows"]] == [3]


def test_inject_rejects_unknown_commands_and_bad_arguments():
    assert not run_inject("rm", ["-rf", "/"])["ok"]
    assert not run_inject("delay", ["TU701"])["ok"]               # 2 arguments attendus
    assert not run_inject("queue", ["150; del *"])["ok"]          # caractères refusés
    assert not run_inject("gate_down", ["../G12"])["ok"]


def test_config_lists_scenarios_as_injected():
    from viz.server import scenarios_payload
    scns = {s["name"]: s for s in scenarios_payload()}
    assert set(scns) == {"tu701", "demo_final", "overload_x2"}
    tu = scns["tu701"]
    assert tu["description"]
    assert [(e["at"], e["cmd"]) for e in tu["events"]] == [
        ("10:05", "delay"), ("10:06", "gate_down"), ("10:07", "queue")]
    assert all(e["expect"] for e in tu["events"])
    # --load x2 déjà appliqué : un vol synthétique et une file rejouée en plus.
    over = scns["overload_x2"]["events"]
    assert len(over) == 5
    assert [e["args"][0] for e in over if e["synthetic"] and e["cmd"] == "delay"] == ["TU801"]


@pytest.mark.skipif(not hasattr(signal, "SIGUSR1"), reason="USR1 : Linux/WSL seulement")
def test_reset_signals_run_all_only(tmp_path):
    from viz.server import request_reset
    assert not request_reset(tmp_path)["ok"]                      # run_all non lancé
    (tmp_path / "run_all.pid").write_text(str(os.getpid()))
    assert not request_reset(tmp_path)["ok"]                      # PID d'un autre programme
    # Faux run_all.sh : note la réception de USR1.
    script = tmp_path / "run_all.sh"
    flag = tmp_path / "got_usr1"
    script.write_text(f'trap "touch {flag}; exit 0" USR1\nwhile true; do sleep 0.05; done\n')
    proc = subprocess.Popen(["bash", str(script)])
    try:
        time.sleep(0.3)
        (tmp_path / "run_all.pid").write_text(str(proc.pid))
        assert request_reset(tmp_path)["ok"]
        proc.wait(timeout=5)
        assert flag.exists()
    finally:
        proc.kill()
