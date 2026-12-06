#!/usr/bin/env bash
# Lance les 4 nœuds dans des processus séparés (P1).
#
#   ./run_all.sh            # lance les nœuds, Ctrl+C pour tout arrêter
#   ./run_all.sh --keep-logs   # ne vide pas logs/*.csv au démarrage
#
# Puis, dans un autre terminal :
#   python3 -m scenarios.inject tu701
#   python3 -m tools.timeline
#   python3 -m rt.report      # après Ctrl+C : mesures réelles de T1 à T5
#
# Réinitialisation : le signal USR1 relance les 4 nœuds à l'état initial et vide les
# journaux (bouton « Réinitialiser » de la vue 3D, ou kill -USR1 $(cat logs/run_all.pid)).
set -euo pipefail
cd "$(dirname "$0")"

PYTHON="${PYTHON:-python3}"
NODES=(flight ai decision passenger)
PID_FILE=logs/run_all.pid

clear_logs() { rm -f logs/*.csv logs/rt/*.csv; }

if [[ "${1:-}" != "--keep-logs" ]]; then
    clear_logs
fi
mkdir -p logs

pids=()
stop_nodes() {
    for pid in "${pids[@]}"; do kill -TERM "$pid" 2>/dev/null || true; done
    for pid in "${pids[@]}"; do wait "$pid" 2>/dev/null || true; done
    pids=()
}

start_nodes() {
    for node in "${NODES[@]}"; do
        "$PYTHON" -m "nodes.${node}_node" > "logs/${node}.out" 2>&1 &
        pids+=($!)
    done
    if "$PYTHON" -m common.net 10; then
        echo "4 nœuds prêts (ports 5001-5004). Ctrl+C pour arrêter."
        echo "Sorties console : logs/<nœud>.out ; journaux : logs/<nœud>.csv"
    else
        echo "Un nœud n'a pas démarré, voir logs/*.out" >&2
        return 1
    fi
}

restart=0
trap 'restart=1' USR1
trap 'echo; echo "Arrêt des nœuds..."; stop_nodes; exit 0' INT TERM
trap 'rm -f "$PID_FILE"' EXIT
echo $$ > "$PID_FILE"

start_nodes || { stop_nodes; exit 1; }

while true; do
    # Rend la main quand un signal arrive, ou quand tous les nœuds sont arrêtés. Une demande
    # reçue pendant le démarrage (drapeau déjà levé) est traitée sans attendre.
    (( restart )) || wait || true
    if (( restart )); then
        restart=0
        echo
        echo "Réinitialisation : arrêt des nœuds, journaux vidés, relance..."
        stop_nodes
        clear_logs
        start_nodes || { stop_nodes; exit 1; }
    else
        echo "Nœuds arrêtés." >&2
        exit 1
    fi
done
