#!/usr/bin/env bash
# Simulacro de pausa de seyf_advance (tarea 1.15, docs/runbook.md): pausa,
# comprueba que open_advance se rechaza con Paused (#1) y reanuda. Firma la
# llave admin desde la computadora de quien la tiene; el script no guarda llaves.
#
#   ADMIN=<identidad de stellar keys> CONTRATO=C… bash scripts/drill-pausa.sh
#   RED=testnet ADMIN=… CONTRATO=… bash scripts/drill-pausa.sh   # ensayo
#
# Mainnet usa RPC_URL (por defecto el mismo proveedor público que el keeper).
# Si el admin es una cuenta multifirma, este script no sirve: se usa
# scripts/multisig.sh invocar … pause / unpause (ver docs/runbook.md).
set -euo pipefail

RED="${RED:-mainnet}"
: "${ADMIN:?define ADMIN con la identidad de la llave admin}"
: "${CONTRATO:?define CONTRATO con el C… de seyf_advance}"
case "$RED" in
  mainnet) RPC_URL="${RPC_URL:-https://mainnet.sorobanrpc.com}"; PASS='Public Global Stellar Network ; September 2015'; EXP=public ;;
  testnet) RPC_URL="${RPC_URL:-https://soroban-testnet.stellar.org}"; PASS='Test SDF Network ; September 2015'; EXP=testnet ;;
  *) echo "RED debe ser mainnet o testnet" >&2; exit 1 ;;
esac
NET=(--rpc-url "$RPC_URL" --network-passphrase "$PASS")
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT

ADMIN_G="$(stellar keys address "$ADMIN")"
lee() { stellar contract invoke --quiet "${NET[@]}" --id "$CONTRATO" --source-account "$ADMIN_G" --send=no -- "$@"; }
envia() { # función → imprime el enlace de la tx
  stellar contract invoke "${NET[@]}" --id "$CONTRATO" --source-account "$ADMIN" --send=yes -- "$1" 2>"$TMP/log" >/dev/null \
    || { cat "$TMP/log" >&2; exit 1; }
  grep -o "https://stellar.expert[^ ]*" "$TMP/log" | tail -1
}
# Los contratos con vencimiento piden además el adelanto máximo y los días de gracia.
GRACIA="$(lee params | sed -n 's/.*"expiry_grace_days":\([0-9]*\).*/\1/p')"
EXTRA=()
[ -z "$GRACIA" ] || EXTRA=(--max_advance 1000000000 --grace_days "$GRACIA")
# Sin --quiet: con él, la CLI no imprime el error de la simulación.
abrir_simulado() {
  if stellar contract invoke "${NET[@]}" --id "$CONTRATO" --source-account "$ADMIN_G" --send=no \
      -- open_advance --user "$ADMIN_G" --shares 1 --term_days 1 --min_advance 1 ${EXTRA[@]+"${EXTRA[@]}"} >"$TMP/sim" 2>&1; then
    echo ok
  else
    grep -o 'Error(Contract, #[0-9]*)' "$TMP/sim" | head -1 || echo "error sin código: $(tail -1 "$TMP/sim")"
  fi
}

[ "$(lee admin | tr -d '"')" = "$ADMIN_G" ] || { echo "ERROR: $ADMIN no es el admin del contrato" >&2; exit 1; }
[ "$(lee is_paused)" = false ] || { echo "ERROR: el contrato ya está pausado; no se hace el simulacro" >&2; exit 1; }
echo "== Estado inicial ($RED): pausado=false, outstanding=$(lee outstanding), tesorería=$(lee treasury)"

T0=$(date +%s)
aviso() { echo "ATENCIÓN: el simulacro se detuvo y el contrato puede seguir PAUSADO. Revisa is_paused y reanuda con unpause." >&2; }
trap 'rm -rf "$TMP"; aviso' EXIT
echo "== 1. Pausa"
envia pause
[ "$(lee is_paused)" = true ] || { echo "ERROR: no quedó pausado" >&2; exit 1; }
echo "   pausado en $(( $(date +%s) - T0 )) s"

echo "== 2. open_advance (simulado) con el contrato en pausa"
R="$(abrir_simulado)"; echo "   $R"
[ "$R" = 'Error(Contract, #1)' ] || { echo "ERROR: se esperaba Paused (#1)." >&2; exit 1; }

echo "== 3. Reanudar"
envia unpause
[ "$(lee is_paused)" = false ] || { echo "ERROR: sigue pausado" >&2; exit 1; }
echo "   open_advance (simulado) ya no da Paused: $(abrir_simulado)"
trap 'rm -rf "$TMP"' EXIT
echo "== Simulacro completo en $(( $(date +%s) - T0 )) s"
