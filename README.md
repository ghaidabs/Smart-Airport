# AI Smart Airport — Projet STR

Système temps réel distribué et simulé : **l'IA prédit, le système temps réel garantit.**
Quand un vol arrive en retard, le système prédit le risque de correspondance manquée et
réaffecte portes et bus avant des deadlines garanties.

Sommaire : [Installation](#1-installation) · [Lancer le système](#2-lancer-le-système) ·
[Injecter des événements](#3-injecter-des-événements) ·
[Lire la chronologie](#4-lire-la-chronologie) · [Tests](#5-tests) ·
[Architecture](#6-architecture) · [Brancher sa partie](#7-brancher-sa-partie) ·
[Dépannage](#8-dépannage)

---

## 1. Installation

Prérequis : **Python 3.11 ou plus**, sous **Linux (Ubuntu) ou WSL2** pour la démo et les
mesures. Windows natif suffit pour développer (voir [section 2](#sous-windows-développement)).

```bash
git clone <url-du-dépôt> smart-airport
cd smart-airport
python3 -m venv .venv
source .venv/bin/activate          # Windows : .venv\Scripts\activate
pip install -r requirements.txt
```

## 2. Lancer le système

Il faut **deux terminaux** : un pour les 4 nœuds, un pour injecter les événements (et un
troisième pour la [vue 3D](#vue-3d-démo)).

> **Activer l'environnement virtuel dans chaque terminal** (`source .venv/bin/activate`,
> l'invite commence alors par `(.venv)`). Sinon `run_all.sh` utilise le Python du
> système, le nœud `ai` s'arrête sur `No module named 'numpy'` et le lancement échoue
> avec `nœuds absents`.

### Sous Linux / WSL (démo et mesures)

Terminal 1 :

```console
$ source .venv/bin/activate
$ ./run_all.sh
nœuds prêts
4 nœuds prêts (ports 5001-5004). Ctrl+C pour arrêter.
Sorties console : logs/<nœud>.out ; journaux : logs/<nœud>.csv
```

`run_all.sh` vide `logs/*.csv` à chaque lancement (`./run_all.sh --keep-logs` pour les
garder). **Ctrl+C** arrête les 4 nœuds.

**Revenir à l'état initial** (vols sans retard, toutes les portes en service, file vide) :
bouton **↺ Réinitialiser l'aéroport** de la [vue 3D](#vue-3d-démo), ou
`kill -USR1 $(cat logs/run_all.pid)`. `run_all.sh` relance alors les 4 nœuds et vide les
journaux ; la page repart de zéro toute seule. Sous Windows (`run_all.ps1`) : Ctrl+C puis
relancer.

| Variable | Effet |
| --- | --- |
| `PYTHON=.venv/bin/python ./run_all.sh` | Choisit l'interpréteur sans activer l'environnement virtuel |
| `SA_DISPATCH_MODE=AI ./run_all.sh` | T4 trie les décisions par risque IA décroissant (`SmartDispatcher`, mode `AI`). Par défaut : `FIXED`, priorité fixe par type de message |

### Sous Windows (développement)

Terminal 1 (PowerShell) :

```console
PS> powershell -ExecutionPolicy Bypass -File .\run_all.ps1
nœuds prêts
4 nœuds prêts (ports 5001-5004). Ctrl+C pour arrêter.
```

Options : `-KeepLogs`, `-Python py`. Dans les commandes suivantes, remplacer `python3` par
`python`.

> L'horloge de Windows avance par pas d'environ 0,5 ms : les latences mesurées y sont
> imprécises. Faire la démo et les mesures M7 sous Linux/WSL.
>
> `run_all.ps1` doit rester enregistré en **UTF-8 avec BOM** : sans BOM, Windows
> PowerShell 5.1 lit mal les accents et le script ne se charge plus.

## 3. Injecter des événements

Terminal 2, depuis la racine du dépôt, nœuds lancés.

### Le scénario de référence

```console
$ python3 -m scenarios.inject tu701
[10:05] delay TU701 20 -> flight corr_id=evt-e909-0001 : envoyé
[10:06] gate_down G12 -> flight corr_id=evt-e909-0002 : envoyé
[10:07] queue 120 -> passenger corr_id=evt-e909-0003 : envoyé
3/3 événement(s) envoyé(s)
```

Les événements respectent l'heure simulée : **1 s réelle = 1 min simulée**, donc 10:05 →
10:07 prend 2 s. Chaque événement reçoit un `corr_id`, qui sert ensuite à le suivre
dans la chronologie.

### Toutes les commandes

| Commande | Effet |
| --- | --- |
| `python3 -m scenarios.inject tu701` | Scénario de référence : TU701 +20 min, G12 indisponible, file à 120 |
| `python3 -m scenarios.inject demo_final` | Variante de la démo : +25 min, G12 indisponible, file à 150 |
| `python3 -m scenarios.inject overload_x2` | Démo finale avec deux fois plus d'événements |
| `python3 -m scenarios.inject play mon_scenario.json` | Rejoue un fichier de scénario |
| `python3 -m scenarios.inject delay TU701 25` | Un vol annonce un retard (min) |
| `python3 -m scenarios.inject gate_down G12` | Une porte devient indisponible |
| `python3 -m scenarios.inject queue 150` | Nouvelle longueur de la file de sécurité |

| Option | Effet |
| --- | --- |
| `--load x2` | Multiplie les événements : chaque `delay` est dupliqué sur un vol synthétique (TU801, TU802...), chaque `queue` est rejoué ; `gate_down` n'est pas dupliqué |
| `--rate 50` | Envoie à 50 messages par seconde (ignore l'heure simulée) |
| `--fast` | Envoie tout sans attendre |

Exemples :

```console
$ python3 -m scenarios.inject tu701 --load x2 --fast
$ python3 -m scenarios.inject queue 80        # sous le seuil de 100 : pas d'alerte
$ python3 -m scenarios.inject delay TU799 30  # vol inconnu : créé comme vol synthétique
```

Format d'un fichier de scénario (`scenarios/tu701.json`). `description` et `expect`
(résultat attendu, facultatif) sont affichés dans le panneau Scénario de la vue 3D :

```json
{
  "name": "tu701",
  "description": "Scénario de référence : TU701 +20 min, G12 indisponible, file à 120.",
  "load": 1,
  "events": [
    {"at": "10:05", "cmd": "delay", "args": ["TU701", 20], "expect": "TU701 SURVEILLE (0,66)"},
    {"at": "10:06", "cmd": "gate_down", "args": ["G12"]},
    {"at": "10:07", "cmd": "queue", "args": [120]}
  ]
}
```

## 4. Lire la chronologie

`tools/timeline.py` fusionne les journaux des nœuds (`logs/*.csv`).

### Résumé : temps de bout en bout

```console
$ python3 -m tools.timeline --summary

== evt-7785-0003  (QUEUE_UPDATE injector->passenger)
   bout en bout : 1re décision 2.904 ms, dernière 62.338 ms (4 décision(s))
   réseau (aller simple) :
     flight->ai             moy    0.219 ms   max    0.219 ms   n=1
     ai->decision           moy    0.139 ms   max    0.162 ms   n=3
     ...
```

- **bout en bout** : de l'envoi de l'événement par l'injecteur à la première et à la
  dernière décision. C'est la réponse à « quel a été le temps de réponse ? ».
- **réseau** : latence aller simple par lien (appariement `SEND` / `RECV` par id).
- **traitement par nœud** : temps entre la réception d'un message et l'envoi suivant. Pour
  `flight`, il inclut l'attente du prochain réveil de T1 (au plus 100 ms).

### Chronologie complète ou d'un seul événement

```console
$ python3 -m tools.timeline                          # tout
$ python3 -m tools.timeline --corr evt-7785-0003     # un seul événement
    t (ms)  nœud      thread           événement      détail
     0.000  injector  MainThread       SEND           QUEUE_UPDATE injector->passenger
     2.448  passenger T5               SEND           SECURITY_ALERT passenger->decision
     2.904  decision  decision-main    DECISION       {"flight":null,"level":"CRITIQUE","actions":["open_security_lane"],...}
    59.344  flight    T1               T1_DETECT      {"flights":3,"merged_corr_ids":[]}
    60.726  ai        T3               RISK_RESULT    TU701=0.97 TU703=0.60 TU702=0.00 (inf. 0.5 ms)
    61.207  flight    flight-main      GATE_RESERVED  {"flight":"TU701","gate":"G15"}
    62.338  decision  decision-main    DECISION       {"flight":"TU701","level":"CRITIQUE","risk":0.97,"gate":"G15",...}
$ python3 -m tools.timeline --csv experiments/results/e2e.csv   # export du résumé
```

### Mesures réelles de T1 à T5

Après **Ctrl+C** dans le terminal de `run_all.sh`, chaque nœud écrit `logs/rt/<nœud>_jobs.csv` :

```console
$ python3 -m rt.report
$ python3 -m rt.report --csv experiments/results/live.csv   # export du résumé
```

### Résultat attendu pour `tu701`

Valeurs du modèle `risk-v1` :

| Événement | Décisions |
| --- | --- |
| 10:05 TU701 +20 min | TU701 **SURVEILLE** (0,66) ; TU703 AUCUNE (0,08) ; TU702 AUCUNE (0,00) |
| 10:06 G12 indisponible | TU701 perd sa porte, reste **SURVEILLE** (0,66) ; les autres vols ne changent pas |
| 10:07 file à 120 | Alerte : ouverture d'une file de sécurité. TU701 **CRITIQUE** (0,97) : **G15**, 2 bus, coupe-file, notification ; TU703 SURVEILLE (0,60) ; TU702 AUCUNE (0,00) |

Comme dans le guide, TU701 devient critique une fois les trois perturbations connues de
l'IA. Les risques du guide (0,87 / 0,65 / 0,20) sont indicatifs : les niveaux de décision
sont les mêmes, les valeurs viennent du modèle entraîné.

Dans la vue 3D, le panneau **Scénario** montre la même chose en direct : la description
et la chronologie avant le lancement, puis l'effet de chaque événement.

### Vue 3D (démo)

Avec les nœuds lancés, dans un autre terminal :

```console
$ python3 -m viz.server
Visualisation : http://127.0.0.1:8765  (Ctrl+C pour arrêter)
```

Ouvrir <http://127.0.0.1:8765> : l'aéroport en 3D (avions, portes, bus, file de sûreté)
et, au-dessus, les 4 nœuds avec chaque message TCP qui circule entre eux. Les boutons de
la page lancent l'injecteur. La vue ne fait que lire `logs/*.csv` : elle montre ce que
les nœuds font réellement. Détails : [viz/README.md](viz/README.md).

## 5. Tests

```console
$ python3 -m pytest tests -v
...
132 passed
```

| Fichiers | Ce qui est vérifié |
| --- | --- |
| `test_protocol_net.py` | Protocole, découpage TCP, reconnexion |
| `test_ai_*.py` | Modèle, politique, nœuds IA et Décision |
| `test_rt.py`, `test_rt_priority.py` | Tâches périodiques et sporadiques, moniteurs, table des tâches, priorités |
| `test_rt_wiring.py` | Branchement de T1 à T5 dans les nœuds |
| `test_gate_manager.py`, `test_bus_pool.py`, `test_event_buffer.py` | Portes, pool de bus et tampon borné (P4) |
| `test_sched_*.py`, `test_aperiodic.py` | Analyse d'ordonnançabilité, simulateur, Gantt, serveurs apériodiques (P5) |
| `test_smart_dispatcher.py`, `test_p5_priority_inversion.py` | `SmartDispatcher` FIXED / AI, inversion de priorité (P5) |
| `test_viz_server.py` | Serveur de la vue 3D |
| `test_e2e_tu701.py` | Scénario complet sur les 4 nœuds et exécution réelle des 5 tâches |

`test_e2e_tu701.py` lance lui-même les 4 nœuds et rejoue `tu701` : **à relancer après
chaque branchement** de l'intégration en relais. Il est ignoré (`SKIPPED`) si des nœuds
tournent déjà sur les ports 5001 à 5004 : arrêter `run_all` avant.

## 6. Architecture

| Nœud | Port | Rôle | Tâches |
| --- | --- | --- | --- |
| `flight` | 5001 | Vols et ressources (portes) | T1 FlightMonitor, périodique 100 ms |
| `ai` | 5002 | Inférence du risque | T3 AIInference, sporadique |
| `decision` | 5003 | Politique et décision | T4 DecisionResource, FIFO mesurée |
| `passenger` | 5004 | File de sécurité et bus | T2 QueueMonitor (500 ms), T5 SecurityAlert |

Les nœuds sont des **processus séparés** qui échangent des **messages JSON sur TCP**,
précédés de leur longueur sur 4 octets (annexe A du guide). Chaîne du scénario TU701 :

```
injector --FLIGHT_DELAY / GATE_UNAVAILABLE--> flight (met à jour FlightTable)
injector --QUEUE_UPDATE--> passenger --QUEUE_UPDATE(wait_min)--> flight
                               └-- T5 --SECURITY_ALERT--> decision --DECISION--> tous

T1 (toutes les 100 ms) --RISK_REQUEST--> ai/T3 --RISK_RESULT--> decision/T4
decision --GATE_REQUEST--> flight --GATE_ASSIGNED--> decision
decision --PAX_ACTION--> passenger --PAX_DONE--> decision --DECISION--> tous
```

T1 envoie au plus une requête par réveil, avec tous les vols. Si plusieurs événements
arrivent entre deux réveils, ils sont regroupés : la requête garde le `corr_id` et le
`t0_ns` du plus ancien, et cite les autres dans `merged_corr_ids`.

| Fichier | Contenu |
| --- | --- |
| `common/protocol.py` | `Message` (annexe A), types, sérialisation et découpage des trames |
| `common/net.py` | `NodeServer` (réception), `Sender` / `send` (connexions persistantes, reconnexion, `TCP_NODELAY`) |
| `common/config.py` | Ports, échelle de temps, graine 42, vols et portes du scénario |
| `common/logger.py` | Journal CSV `ts_ns, node, thread, corr_id, event, detail` |
| `nodes/base_node.py` | Squelette commun des nœuds |
| `rt/runtime.py` | Tâches et mesures temps réel de chaque nœud |
| `rt/monitors.py` | Corps de T1, T2 et T5, état partagé `FlightTable` |
| `rt/report.py` | Résumé des mesures réelles (`logs/rt/`) |
| `scenarios/inject.py` | Injecteur pour le professeur |
| `tools/timeline.py` | Chronologie et temps de bout en bout |

Deux identifiants suivent chaque message :

- `id` : unique par message, apparie `SEND` et `RECV` (latence réseau) ;
- `corr_id` : identifiant de l'événement initial, recopié dans toute la chaîne avec
  `payload.t0_ns` (son horodatage) par `Message.derive`. Il donne `latency_ms` dans
  le message `DECISION`.

## 7. Brancher sa partie

État de l'intégration en relais :

| Brique | État | Reste à brancher |
| --- | --- | --- |
| Réseau, injecteur, chronologie (P1) | **Branché** | — |
| `RiskPredictor`, `policy.decide` (P2) | **Branché** | — |
| T1, T2, T3, T5 et mesures (P3) | **Branché** | — |
| Portes dans `flight` | `GateManager`, réserve la porte libre la plus proche | Intégré (P4) |
| Bus dans `passenger` | `BusPool`, réservation tout ou rien ; marche si indisponible | Intégré (P4) |
| Tampons des nœuds et des tâches | `EventBuffer` borné | Intégré (P4) |
| T4 dans `decision` | `SmartDispatcher`, deux workers, mode `FIXED` ou `AI` (`SA_DISPATCH_MODE`) | Intégré (P5) |

Pour remplacer un mock : modifier le handler du nœud, ou en enregistrer un nouveau
dans `setup()`.

```python
from common.protocol import MessageType as T
from nodes.base_node import BaseNode

class AINode(BaseNode):
    name = "ai"

    def setup(self):
        self.on(T.RISK_REQUEST, self.on_risk_request)   # handler par type de message

    def on_risk_request(self, msg):
        # reply() recopie corr_id et t0_ns : la chronologie reste reliée
        self.reply(msg, T.RISK_RESULT, "decision", {"flight": "TU701", "risk": 0.87})
```

Le tampon de réception du `NodeServer` est un `EventBuffer` par défaut. Une tâche se
déclare dans `setup()` avec
`self.rt.periodic("T1", corps)` ou `self.rt.sporadic("T3", corps)` : `BaseNode` la démarre
et l'arrête.

Si une brique n'est pas prête lors de l'intégration, le système tourne avec le mock
correspondant : il reste toujours démontrable.

## 8. Dépannage

| Symptôme | Cause et solution |
| --- | --- |
| `ÉCHEC (nœud lancé ?)` dans l'injecteur | Les nœuds ne tournent pas : lancer `run_all` dans un autre terminal |
| `nœuds absents` / `Un nœud n'a pas démarré` | Lire `logs/<nœud>.out` (Linux) ou `logs/<nœud>.err` (Windows) : port déjà utilisé, erreur Python |
| `logs/ai.out` : `No module named 'numpy'` | Environnement virtuel non activé : `source .venv/bin/activate`, ou `PYTHON=.venv/bin/python ./run_all.sh` |
| Port 5001 à 5004 déjà utilisé | Un ancien nœud tourne encore : `pkill -f nodes.` (Linux) ou fermer ses fenêtres (Windows) |
| `rt.report` : *Aucune mesure* | Les mesures sont écrites à l'arrêt : faire Ctrl+C dans `run_all.sh`. Sous Windows, `run_all.ps1` force l'arrêt et ne les écrit pas |
| `test_e2e_tu701` `SKIPPED` | Des nœuds tournent déjà : arrêter `run_all` |
| `HANDLER_ERROR` dans un journal | Exception dans un handler ; la trace est dans la colonne `detail`, le nœud continue |
| `run_all.ps1` : *Missing closing '}'* | Fichier réenregistré sans BOM : le réenregistrer en « UTF-8 with BOM » |
| WSL : `WSL_E_DISK_CORRUPTED` | Disque virtuel abîmé (souvent un disque C: plein) : libérer de l'espace, puis réparer ou réinstaller Ubuntu |

## Organisation

Une branche par partie (`p1-net`, `p2-ai`, `p3-rt`...), fusion dans `main` par pull
request relue ; `main` toujours exécutable. Graine aléatoire 42 partout. Le guide de
réalisation est dans `docs/`.
