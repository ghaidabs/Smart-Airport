"""Serveur de la visualisation 3D (lecture seule des journaux + injecteur).

Lancement (nœuds lancés par ``run_all`` dans un autre terminal) ::

    python -m viz.server            # puis ouvrir http://127.0.0.1:8765
    python -m viz.server --port 8090

Le serveur ne touche pas aux nœuds : il suit les journaux ``logs/*.csv`` (comme
``tools/timeline.py``), teste les ports 5001 à 5004 pour savoir quels nœuds tournent,
et lance ``scenarios.inject`` quand on clique sur un bouton de la page.

Points d'accès :

- ``GET /api/config`` : portes, vols, nœuds, tâches T1 à T5 ;
- ``GET /api/events?epoch=E&cursor=N`` : lignes de journal nouvelles depuis ``N`` ;
  ``epoch`` change quand les journaux sont vidés (relance de ``run_all``) ;
- ``GET /api/status`` : nœuds à l'écoute ;
- ``POST /api/inject`` : ``{"command": "delay", "args": ["TU701", 25]}`` ;
- ``POST /api/reset`` : demande à ``run_all.sh`` de relancer les 4 nœuds à l'état initial
  (signal USR1, Linux/WSL ; journaux vidés, la page repart de zéro).

N'écoute que sur 127.0.0.1 : l'injecteur n'est pas exposé au réseau.
"""

from __future__ import annotations

import argparse
import csv
import io
import json
import os
import signal
import socket
import subprocess
import sys
import threading
import time
from http import HTTPStatus
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

from common import config

STATIC_DIR = Path(__file__).resolve().parent / "static"
LOG_COLUMNS = ("ts_ns", "node", "thread", "corr_id", "event", "detail")
MAX_ROWS_PER_POLL = 4000

#: Commandes que la page peut lancer, avec leur nombre d'arguments.
INJECT_COMMANDS = {"tu701": 0, "demo_final": 0, "overload_x2": 0,
                   "delay": 2, "gate_down": 1, "queue": 1}


class LogFollower:
    """Suit ``logs/*.csv`` en lisant seulement les octets ajoutés depuis la dernière fois.

    Toutes les lignes lues sont gardées en mémoire, triées par ordre de lecture ; un
    client demande « tout ce qui suit l'indice N ». Si un fichier rétrécit (journaux
    vidés au lancement de ``run_all``), tout repart de zéro avec une nouvelle ``epoch``.
    """

    def __init__(self, log_dir: Path) -> None:
        self.log_dir = log_dir
        self.rows: list[dict] = []
        self.epoch = int(time.time() * 1000)
        self._offsets: dict[Path, int] = {}
        self._partial: dict[Path, str] = {}
        self._lock = threading.Lock()

    def _reset(self) -> None:
        self.rows.clear()
        self._offsets.clear()
        self._partial.clear()
        self.epoch = max(self.epoch + 1, int(time.time() * 1000))  # toujours différente

    def poll(self) -> None:
        with self._lock:
            paths = sorted(self.log_dir.glob("*.csv"))
            known = set(self._offsets)
            if any(p not in paths for p in known) or any(
                    p.stat().st_size < self._offsets.get(p, 0) for p in paths if p.exists()):
                self._reset()
            new: list[dict] = []
            for path in paths:
                try:
                    with open(path, "rb") as f:
                        f.seek(self._offsets.get(path, 0))
                        chunk = f.read()
                except OSError:
                    continue
                if not chunk:
                    continue
                self._offsets[path] = self._offsets.get(path, 0) + len(chunk)
                text = self._partial.pop(path, "") + chunk.decode("utf-8", errors="replace")
                lines = text.split("\n")
                if not text.endswith("\n"):  # ligne en cours d'écriture
                    self._partial[path] = lines.pop()
                for row in csv.reader(io.StringIO("\n".join(lines))):
                    if len(row) != len(LOG_COLUMNS) or row[0] == "ts_ns":
                        continue
                    try:
                        ts = int(row[0])
                    except ValueError:
                        continue
                    new.append({"ts": ts, "node": row[1], "thread": row[2],
                                "corr": row[3], "event": row[4], "detail": row[5]})
            new.sort(key=lambda r: r["ts"])
            self.rows.extend(new)

    def since(self, epoch: int, cursor: int) -> dict:
        self.poll()
        with self._lock:
            if epoch != self.epoch:
                cursor = 0
            rows = self.rows[cursor:cursor + MAX_ROWS_PER_POLL]
            return {"epoch": self.epoch, "cursor": cursor + len(rows),
                    "more": cursor + len(rows) < len(self.rows), "rows": rows}


def nodes_status() -> dict[str, bool]:
    up = {}
    for node in config.NODES:
        with socket.socket() as s:
            s.settimeout(0.05)
            up[node] = s.connect_ex(config.address(node)) == 0
    return up


def config_payload() -> dict:
    try:
        from rt.tasks import load_task_table
        tasks = [{"id": t.task_id, "name": t.name, "node": t.node, "kind": t.kind,
                  "period_ms": t.period_ms, "deadline_ms": t.deadline_ms,
                  "c_ms": t.c_ms, "criticality": t.criticality}
                 for t in load_task_table()]
    except Exception:  # la table de P3 est optionnelle pour la vue
        tasks = []
    return {
        "nodes": list(config.NODES), "ports": config.PORTS,
        "gates": list(config.GATES), "gate_positions_m": config.GATE_POSITIONS_M,
        "flights": config.FLIGHTS, "n_buses": config.N_BUSES,
        "bus_threshold_m": config.BUS_DISTANCE_THRESHOLD_M,
        "security_threshold": config.SECURITY_ALERT_THRESHOLD,
        "security_rate": config.SECURITY_RATE_PAX_PER_MIN,
        "sim_minutes_per_second": config.SIM_MINUTES_PER_REAL_SECOND,
        "tasks": tasks,
        "scenarios": scenarios_payload(),
    }


def scenarios_payload() -> list[dict]:
    """Scénarios nommés, tels que l'injecteur les enverra (``load`` déjà appliqué).

    La page les affiche avant le lancement (description et chronologie), puis suit
    chaque événement dans les journaux. ``expect`` (facultatif) décrit le résultat attendu.
    """
    from scenarios.inject import NAMED_SCENARIOS, Event, apply_load

    out = []
    for name in NAMED_SCENARIOS:
        try:
            data = json.loads((config.SCENARIO_DIR / f"{name}.json").read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        raw = data.get("events", [])
        base = [Event(e.get("at"), e["cmd"], e.get("args", [])) for e in raw]
        expect = {id(ev): e.get("expect") for ev, e in zip(base, raw)}
        load = int(data.get("load", 1))
        events = [{"at": ev.at, "cmd": ev.cmd, "args": ev.args,
                   "synthetic": id(ev) not in expect, "expect": expect.get(id(ev))}
                  for ev in apply_load(base, load)]
        out.append({"name": name, "description": data.get("description", ""),
                    "load": load, "events": events})
    return out


def run_inject(command: str, args: list) -> dict:
    if command not in INJECT_COMMANDS:
        return {"ok": False, "output": f"commande refusée : {command}"}
    if len(args) != INJECT_COMMANDS[command]:
        return {"ok": False, "output": f"{command} attend {INJECT_COMMANDS[command]} argument(s)"}
    clean = [str(a).strip() for a in args]
    if any(not a or not a.replace("-", "").isalnum() for a in clean):
        return {"ok": False, "output": "argument invalide"}
    # Lancé en arrière-plan : un scénario dure quelques secondes (heure simulée).
    # ``ns`` (même horloge que les journaux) permet à la page de reconnaître ce passage.
    ns = time.time_ns()
    proc = subprocess.Popen([sys.executable, "-m", "scenarios.inject", command, *clean],
                            cwd=config.ROOT, stdout=subprocess.PIPE,
                            stderr=subprocess.STDOUT, text=True, encoding="utf-8")
    try:
        out, _ = proc.communicate(timeout=1.0)
        return {"ok": proc.returncode == 0, "output": out.strip(), "ns": ns}
    except subprocess.TimeoutExpired:
        threading.Thread(target=proc.communicate, daemon=True).start()
        return {"ok": True, "output": f"{command} : scénario en cours...", "ns": ns}


def request_reset(log_dir: Path) -> dict:
    """Envoie USR1 à ``run_all.sh`` (PID dans ``logs/run_all.pid``) : nœuds relancés à neuf."""
    if not hasattr(signal, "SIGUSR1"):
        return {"ok": False, "output": "Sous Windows : arrêter run_all.ps1 (Ctrl+C) et le relancer."}
    try:
        pid = int((log_dir / "run_all.pid").read_text().strip())
        cmdline = Path(f"/proc/{pid}/cmdline").read_bytes()
    except (OSError, ValueError):
        return {"ok": False, "output": "run_all.sh n'est pas lancé (ou ancienne version) : le relancer."}
    if b"run_all" not in cmdline:  # PID périmé, réutilisé par un autre processus
        return {"ok": False, "output": "run_all.sh n'est pas lancé : le relancer."}
    try:
        os.kill(pid, signal.SIGUSR1)
    except OSError as exc:
        return {"ok": False, "output": f"signal refusé : {exc}"}
    return {"ok": True, "output": "Réinitialisation : relance des 4 nœuds..."}


class Handler(SimpleHTTPRequestHandler):
    follower: LogFollower

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(STATIC_DIR), **kwargs)

    def log_message(self, fmt: str, *args) -> None:  # pas de trace par requête
        pass

    def end_headers(self) -> None:
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def _json(self, data, status: HTTPStatus = HTTPStatus.OK) -> None:
        body = json.dumps(data, separators=(",", ":")).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self) -> None:
        url = urlparse(self.path)
        q = parse_qs(url.query)
        if url.path == "/api/config":
            return self._json(config_payload())
        if url.path == "/api/status":
            return self._json(nodes_status())
        if url.path == "/api/events":
            try:
                epoch = int(q.get("epoch", ["0"])[0])
                cursor = int(q.get("cursor", ["0"])[0])
            except ValueError:
                return self._json({"error": "paramètres invalides"}, HTTPStatus.BAD_REQUEST)
            return self._json(self.follower.since(epoch, cursor))
        if url.path.startswith("/api/"):
            return self._json({"error": "inconnu"}, HTTPStatus.NOT_FOUND)
        return super().do_GET()

    def do_POST(self) -> None:
        if urlparse(self.path).path == "/api/reset":
            return self._json(request_reset(self.follower.log_dir))
        if urlparse(self.path).path != "/api/inject":
            return self._json({"error": "inconnu"}, HTTPStatus.NOT_FOUND)
        try:
            length = int(self.headers.get("Content-Length", "0"))
            data = json.loads(self.rfile.read(min(length, 10_000)) or b"{}")
            result = run_inject(str(data.get("command", "")), list(data.get("args", [])))
        except (ValueError, TypeError) as exc:
            result = {"ok": False, "output": f"requête invalide : {exc}"}
        self._json(result)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Visualisation 3D de Smart Airport")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--log-dir", type=Path, default=config.LOG_DIR)
    opts = parser.parse_args(argv)
    opts.log_dir.mkdir(parents=True, exist_ok=True)
    Handler.follower = LogFollower(opts.log_dir)
    server = ThreadingHTTPServer(("127.0.0.1", opts.port), Handler)
    print(f"Visualisation : http://127.0.0.1:{opts.port}  (Ctrl+C pour arrêter)", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
