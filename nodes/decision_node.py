from __future__ import annotations

import os
import time

from common import config
from common.protocol import Message, MessageType as T
from decision.policy import CRITICAL, decide as policy_decide
from nodes.base_node import BaseNode
from sched.smart_dispatcher import DispatchJob, SmartDispatcher

GATE_DEADLINE_MS = 100
#: Messages traités par T4 DecisionResource, ordonnés par le SmartDispatcher (P5).
T4_MESSAGES = frozenset({T.RISK_RESULT, T.GATE_ASSIGNED, T.PAX_DONE, T.SECURITY_ALERT})


def latency_ms(msg: Message) -> float | None:
    t0 = msg.payload.get("t0_ns")
    return None if t0 is None else round((time.time_ns() - t0) / 1e6, 3)


class DecisionNode(BaseNode):
    name = "decision"

    def setup(self) -> None:
        #: (corr_id, vol) -> contexte de la décision en cours
        self.pending: dict[tuple[str, str], dict] = {}
        #: vol -> dernière prise en charge exécutée (porte, bus, eta, actions). Chaque
        #: RISK_REQUEST contient tous les vols : sans cette mémoire, une nouvelle
        #: prédiction relancerait bus et coupe-file pour un vol déjà pris en charge.
        self.served: dict[str, dict] = {}
        mode = os.environ.get("SA_DISPATCH_MODE", "FIXED").upper()
        # Un seul worker : T4 est une tâche unique, ses jobs s'exécutent dans l'ordre
        # de priorité du dispatcher et accèdent à pending/served sans verrou.
        self.dispatcher = SmartDispatcher(mode=mode if mode in ("FIXED", "AI") else "FIXED",
                                          workers=1)
        self.on(T.RISK_RESULT, self.on_risk)
        self.on(T.GATE_ASSIGNED, self.on_gate_assigned)
        self.on(T.PAX_DONE, self.on_pax_done)
        self.on(T.SECURITY_ALERT, self.on_security_alert)

    def teardown(self) -> None:
        self.dispatcher.shutdown()

    def dispatch(self, msg: Message) -> None:
        if msg.type in T4_MESSAGES:
            risk = msg.payload.get("risk")
            band = 0 if msg.type == T.SECURITY_ALERT else 1
            deadline = msg.payload.get("deadline_ns", time.time_ns() + GATE_DEADLINE_MS * 1_000_000)
            def run(_job) -> None:
                self.rt.run_job("T4", msg, lambda: super(DecisionNode, self).dispatch(msg))
            if not self.rt.started:  # tests unitaires : exécution directe
                run(None)
                return
            self.dispatcher.submit(DispatchJob(
                name=msg.type,
                event_type=msg.type,
                action=run,
                deadline=deadline,
                risk=risk,
                band=band,
            ))
        else:
            super().dispatch(msg)

    def decide(self, msg: Message, payload: dict) -> None:
        payload["latency_ms"] = latency_ms(msg)
        self.log.log("DECISION", msg.corr_id, payload)
        self.broadcast(msg, T.DECISION, payload)

    def on_risk(self, msg: Message) -> None:
        p = msg.payload
        flight, risk = p["flight"], p["risk"]
        policy = policy_decide(flight, risk)  # P2 : niveau et actions selon le risque
        if policy["level"] == CRITICAL:
            ctx = p.get("context", {})
            self.pending[(msg.corr_id, flight)] = {
                "risk": risk, "n_connecting": p.get("features", {}).get("n_connecting", 0),
                "connection_gate": ctx.get("connection_gate", "G03")}
            # Toujours redemandé : le nœud Vols garde la porte actuelle, ou en réserve
            # une nouvelle si le vol a perdu la sienne entre-temps.
            self.reply(msg, T.GATE_REQUEST, "flight", {
                "flight": flight, "near_gate": ctx.get("connection_gate"),
                "deadline_ns": time.time_ns() + GATE_DEADLINE_MS * 1_000_000})
        else:  # SURVEILLE ou AUCUNE
            self.decide(msg, {"flight": flight, "level": policy["level"], "risk": risk,
                              "actions": policy["actions"]})

    def on_gate_assigned(self, msg: Message) -> None:
        flight, gate = msg.payload["flight"], msg.payload["gate"]
        ctx = self.pending.get((msg.corr_id, flight))
        if ctx is None:
            self.log.log("UNEXPECTED", msg.corr_id, msg.short())
            return
        if gate is None:
            self.pending.pop((msg.corr_id, flight))
            self.decide(msg, {"flight": flight, "level": "CRITIQUE", "risk": ctx["risk"],
                              "actions": ["no_gate", "notify"]})
            return
        served = self.served.get(flight)
        if served is not None and served["gate"] == gate:
            # Même porte qu'à la dernière prise en charge : pas de nouvelle action
            # passagers, on rediffuse la décision avec le risque mis à jour.
            self.pending.pop((msg.corr_id, flight))
            self.decide(msg, {"flight": flight, "level": "CRITIQUE", "risk": ctx["risk"],
                              **served})
            return
        # La distance réelle de la porte attribuée décide du bus (règle de decision/policy.py).
        distance = config.gate_distance(gate, ctx["connection_gate"])
        actions = policy_decide(flight, ctx["risk"], {"gate_distance_m": distance})["actions"]
        ctx.update(gate=gate, actions=actions)
        self.reply(msg, T.PAX_ACTION, "passenger", {
            "flight": flight, "group_size": ctx["n_connecting"], "risk": ctx["risk"],
            "gate": gate, "connection_gate": ctx["connection_gate"], "actions": actions})

    def on_pax_done(self, msg: Message) -> None:
        flight = msg.payload["flight"]
        ctx = self.pending.pop((msg.corr_id, flight), None)
        if ctx is None:
            self.log.log("UNEXPECTED", msg.corr_id, msg.short())
            return
        served = {"gate": ctx["gate"], "buses": msg.payload["buses"],
                  "eta_min": msg.payload["eta_min"],
                  "actions": msg.payload.get("actions", ctx["actions"])}
        self.served[flight] = served
        self.decide(msg, {"flight": flight, "level": "CRITIQUE", "risk": ctx["risk"],
                          **served})

    def on_security_alert(self, msg: Message) -> None:
        self.decide(msg, {"flight": None, "level": "CRITIQUE",
                          "actions": ["open_security_lane"], **msg.payload})


if __name__ == "__main__":
    DecisionNode().run()
