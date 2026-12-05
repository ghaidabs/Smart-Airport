"""Tests du serveur de la visualisation 3D (lecture des journaux, injecteur filtré)."""

from __future__ import annotations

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
