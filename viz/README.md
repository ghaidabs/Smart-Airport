# Vue 3D de l'aéroport et du système

Page web en 3D (Three.js) qui rejoue en direct ce que font les 4 nœuds. Elle sert à la
démo : le jury voit l'événement, les messages entre les nœuds, la décision et son effet
sur l'aéroport, avec la latence mesurée.

## Lancement

```console
$ ./run_all.sh                 # terminal 1 (Windows : .\run_all.ps1)
$ python3 -m viz.server        # terminal 2
Visualisation : http://127.0.0.1:8765  (Ctrl+C pour arrêter)
```

Ouvrir <http://127.0.0.1:8765> dans Chrome, Edge ou Firefox, puis cliquer sur
**Scénario TU701** (ou lancer `python3 -m scenarios.inject tu701` dans un terminal).

Options : `python3 -m viz.server --port 8090`, `--log-dir chemin/vers/logs`.

Adresses utiles :

| Adresse | Effet |
| --- | --- |
| `/?view=system` | Démarre sur la vue des nœuds (`overview`, `gates`, `system`, `security`, `follow`) |
| `/?replay` | Rejoue les journaux existants au chargement, sans nœuds lancés |
| `/?replay&view=gates` | Les deux à la fois |
| `/?film` | Lance le film du scénario TU701 au chargement |

## Film du scénario TU701

Bouton **🎬 Film du scénario TU701** (ou `/?film`) : le scénario est raconté comme un film,
plan par plan, avec des mouvements de caméra continus et un sous-titre à chaque étape.

1. tableau des arrivées du hall : TU701 passe en « RETARDÉ +20 MIN » ;
2. couche système : T1 envoie RISK_REQUEST, l'IA (T3) prédit, la Décision (T4) répond SURVEILLE ;
3. dehors : TU701 atterrit et roule vers G12, puis G12 tombe en panne et l'avion recule ;
4. contrôle de sûreté : la file monte à 120, T5 alerte, un 2e poste ouvre ;
5. nouvelle prédiction CRITIQUE, porte G15 réservée, 2 bus demandés ;
6. TU701 roule vers G15, les bus emmènent les passagers à G03, le tableau affiche la nouvelle
   porte ; bilan des décisions avec leurs latences.

- **Nœuds lancés** : le film injecte `tu701` dans les vrais nœuds, attend la décision finale
  dans les journaux (quelques secondes, pendant le plan d'ouverture), puis rejoue ce passage.
  Pour partir d'un aéroport « normal », relancer `run_all` avant (sinon G12 est déjà HS).
- **Nœuds arrêtés** : relecture du dernier scénario présent dans `logs/`.
- Durée : environ 2 min. **Échap** pour quitter (le reste est appliqué sans animation).
- Seul l'affichage est ralenti : latences, risques et portes viennent des journaux. Sous
  Windows, des lignes ont parfois le même horodatage (horloge à ~1 ms) : le film les remet
  dans l'ordre de causalité (`PAX_ACTION` avant `PAX_DONE`...).

## Ce que montre la page

**Scène 3D**

- **Aéroport** : piste, voie de circulation, terminal, portes G03 à G20 (vert libre,
  bleu occupée, rouge hors service), tour de contrôle, dépôt de 5 bus.
- **Avions** : en attente au-dessus de la piste, ils atterrissent à leur première
  décision et roulent vers leur porte ; un vol qui perd sa porte attend sur l'aire, puis
  roule vers la nouvelle. L'étiquette donne retard, porte, risque et niveau.
- **Bus et coupe-file** : les bus partent de la porte attribuée vers la porte de
  correspondance G03 ; sans bus, les passagers marchent.
- **Contrôle de sûreté** : la file (une figurine par passager, jusqu'à 200), les postes
  ouverts (voyant vert) ; une alerte en ouvre un de plus.
- **Système distribué** (au-dessus du terminal) : les 4 nœuds et l'injecteur. Chaque
  message `SEND` des journaux devient une boule qui vole de l'émetteur au destinataire,
  couleur selon le type (légende en bas). Un nœud arrêté devient gris.

**Panneaux**

- haut : heure simulée, état des 4 nœuds (test des ports 5001 à 5004), compteurs,
  latence de bout en bout de la dernière décision (sans couleur : aucune deadline de bout en
  bout n'est fixée par le guide) ;
- gauche : injecteur, **scénario** (voir ci-dessous), vues, ralenti, rejeu, tâches T1 à T5
  (P, D, activations observées) ;
- droite : vols (risque et niveau), portes, bus, file de sûreté, fil des décisions avec
  leur latence ;
- bas : légende des messages et derniers messages.

## Réinitialiser

Bouton **↺ Réinitialiser l'aéroport** (en haut à gauche) : `run_all.sh` relance les 4 nœuds
(signal USR1, PID dans `logs/run_all.pid`) et vide les journaux. Vols, portes, bus et file
reviennent à l'état initial et la page repart de zéro. Linux/WSL seulement ; sous Windows,
arrêter `run_all.ps1` (Ctrl+C) et le relancer.

## Panneau « Scénario »

Il dit de quoi parle un scénario **avant** de regarder les décisions :

- **Aperçu** : survoler un bouton (Scénario TU701, Démo finale, Surcharge ×2) affiche la
  description et la chronologie des événements qui seront injectés (heure simulée,
  événement, nœud destinataire) et, pour `tu701`, le résultat attendu de chaque étape.
- **En cours / terminé** : chaque événement passe de « à venir » à « envoyé » (instant
  réel), puis affiche les décisions qu'il a provoquées : niveau, risque, porte
  et latence de la 1re décision. Un événement regroupé avec un autre par T1 l'indique.
- Un scénario lancé **depuis un terminal** (`python3 -m scenarios.inject ...`) est suivi
  aussi ; il prend le nom du scénario dès que tous ses événements concordent.

Les données viennent de `scenarios/*.json` (champs `description` et, par événement,
`expect` facultatif) via `/api/config`, et des journaux pour le suivi.

## Ralenti

Une chaîne complète dure quelques millisecondes : trop vite pour l'œil. La page
espace donc l'affichage des messages (curseur **Ralenti**, 120 ms par défaut). Les
latences affichées sont les vraies, lues dans les journaux. Le ralenti se coupe tout seul
si plus de 150 lignes attendent (surcharge ×2).

## Fonctionnement

```
logs/*.csv ──► viz/server.py ──► /api/events ──► app.js ──► scene.js (Three.js)
                     │                              │
               test des ports                 boutons ──► /api/inject ──► scenarios.inject
```

- `server.py` (bibliothèque standard) suit les journaux en ne lisant que les octets
  ajoutés ; si un fichier rétrécit (`run_all` vide les journaux), l'« époque » change et
  la page repart de zéro. Il n'écoute que sur 127.0.0.1 et n'accepte que les commandes
  de l'injecteur, avec des arguments alphanumériques.
- `app.js` transforme chaque ligne en action (`SEND`, `FLIGHT_STATE`, `GATE_DOWN`,
  `GATE_RESERVED`, `QUEUE_STATE`, `T1_DETECT`, `DECISION`, `SEND_FAIL`, `DROP`...).
- `scene.js` construit le monde et l'anime ; aucune logique métier.
- `static/vendor/` contient Three.js r170 : la page marche sans Internet.

La vue ne modifie rien dans les nœuds. Si un nœud journalise un nouvel événement, il
suffit d'ajouter un `case` dans `play()` de `app.js`.

Tests : `python3 -m pytest tests/test_viz_server.py`.
