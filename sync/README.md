# sync/

**Responsable : P4.** Synchronisation et ressources partagées.

Fichiers prévus :

- `gate_manager.py` : moniteur `GateManager` (sémaphore compteur et mutex).
- `bus_pool.py` : pool de 5 bus, allocation « tout ou rien » ; les demandes non
  satisfaites peuvent attendre avec timeout ou être refusées immédiatement.
- `event_buffer.py` : `EventBuffer`, tampon borné producteur-consommateur.
- `race_demo.py` : démonstration reproductible d'une race condition et de sa correction.
- `race_demo.c` et `Makefile` : démonstration C11/POSIX avec atomiques et mutex.

Exécution : `python -m sync.race_demo`, puis sous Linux/WSL `make -C sync run`.

Référence : annexe B du guide.
