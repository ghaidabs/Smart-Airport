# nodes/

**Squelettes : P1.** Les tâches temps réel sont déclarées dans `setup()` via `self.rt` ([`rt/runtime.py`](../rt/runtime.py)).

| Fichier | Port | Branché |
| --- | --- | --- |
| `flight_node.py` | 5001 | T1 (P3), `FlightTable`, `GateManager` (P4) |
| `ai_node.py` | 5002 | T3, `RiskPredictor` (P2) |
| `decision_node.py` | 5003 | `policy.decide` (P2), T4 ordonnée par le `SmartDispatcher` (P5, un worker) |
| `passenger_node.py` | 5004 | T2, T5 (P3), `BusPool` (P4) |

Le port d'un nœud ne s'ouvre qu'après `setup()` : quand `run_all` annonce les nœuds prêts, le modèle IA est chargé et les tâches tournent.

## Prise en charge d'un vol

Chaque `RISK_REQUEST` contient tous les vols : un vol déjà pris en charge est donc
re-prédit à chaque nouvel événement. Le nœud Décision mémorise la dernière prise en
charge de chaque vol (`served`) : si le nœud Vols confirme la même porte, la décision
est rediffusée avec le nouveau risque, sans nouveau `PAX_ACTION` (pas de bus en double).
Si le vol a perdu sa porte, la nouvelle porte déclenche une nouvelle prise en charge.

Le nœud Passagers réserve les bus « tout ou rien » sans attendre ; sans bus libre, les
passagers marchent (`walk` remplace `bus` dans `PAX_DONE`). Les bus reviennent au dépôt
à la fin du trajet simulé.

## Limites connues

- Les portes réservées ne sont jamais libérées : les départs ne sont pas modélisés.
- L'action `open_security_lane` est diffusée (et affichée par la vue 3D), mais le nœud
  Passagers ne change pas son nombre de postes (`OPEN_LANES`) : l'attente simulée reste
  celle d'un poste, ce qui garde le scénario de référence reproductible.
