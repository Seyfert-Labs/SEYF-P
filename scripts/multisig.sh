#!/usr/bin/env bash
# Arma, revisa, firma y envía las transacciones del Manager multifirma del vault
# (tareas 1.10 y 1.11). El script NO guarda llaves ni firma por su cuenta: cada
# firmante corre `firmar` en su propia computadora con su llave del almacén
# seguro del sistema (o un Ledger) y pasa el archivo al siguiente.
#
#   RED=testnet bash scripts/multisig.sh <comando> …   # ensayo
#   bash scripts/multisig.sh <comando> …               # mainnet
#
# Comandos:
#   manager <cuenta-manager> <G1> <G2> <G3> <archivo>
#       Una sola tx de set_options: agrega los 3 firmantes con peso 1, umbrales
#       3/3/3 y llave maestra en 0. La firma la llave maestra de la cuenta
#       manager, que deja de servir en cuanto entra la tx.
#   vault <archivo>
#       create_defindex_vault en la factory (comisión 0, sin upgrade, estrategia
#       USDC Blend). Lee de variables: PAGA (cuenta que paga y envía), MANAGER,
#       EMERGENCIA, REBALANCE y COMISIONES (G… de cada rol).
#   invocar <archivo> <contrato> <función> [args…]
#       Llamada con el Manager como origen (por ejemplo rebalance o
#       set_emergency_manager). Lee MANAGER.
#   revisar <archivo> [G…]
#       Muestra red, origen, operaciones, hash y quién ya firmó. Se corre SIEMPRE
#       antes de firmar.
#   firmar <archivo> <identidad>      (o `firmar <archivo> --ledger`)
#   enviar <archivo>
#
# Mainnet: SDF no corre RPC público. Define RPC_URL con el proveedor elegido.
# Direcciones: soroban/DEPLOYMENTS.md y, para DeFindex y Soroswap, los
# `public/mainnet.contracts.json` de paltalabs/defindex y soroswap/core.
set -euo pipefail

RED="${RED:-mainnet}"
case "$RED" in
  mainnet)
    FACTORY="${FACTORY:-CDKFHFJIET3A73A2YN4KV7NSV32S6YGQMUFH3DNJXLBWL4SKEGVRNFKI}"
    STRATEGY="${STRATEGY:-CDB2WMKQQNVZMEBY7Q7GZ5C7E7IAFSNMZ7GGVD6WKTCEWK7XOIAVZSAP}"
    ROUTER="${ROUTER:-CAG5LRYQ5JVEUI5TEID72EYOVX44TTUJT5BQR2J6J77FH65PCCFAJDDH}"
    PASSPHRASE='Public Global Stellar Network ; September 2015'
    [ -n "${RPC_URL:-}" ] || { echo "ERROR: en mainnet define RPC_URL (SDF no corre RPC público)." >&2; exit 1; }
    ;;
  testnet)
    FACTORY="${FACTORY:-CDSCWE4GLNBYYTES2OCYDFQA2LLY4RBIAX6ZI32VSUXD7GO6HRPO4A32}"
    STRATEGY="${STRATEGY:-CALLOM5I7XLQPPOPQMYAHUWW4N7O3JKT42KQ4ASEEVBXDJQNJOALFSUY}"
    ROUTER="${ROUTER:-CCJUD55AG6W5HAI5LRVNKAE5WDP5XGZBUDS5WNTIVDU7O264UZZE7BRD}"
    PASSPHRASE='Test SDF Network ; September 2015'
    RPC_URL="${RPC_URL:-https://soroban-testnet.stellar.org}"
    ;;
  *) echo "ERROR: RED debe ser mainnet o testnet." >&2; exit 1 ;;
esac
NETARGS=(--rpc-url "$RPC_URL" --network-passphrase "$PASSPHRASE")
# Margen de cómputo sobre la simulación (rescue y rebalance tocan Blend).
MARGEN="${MARGEN:-2000000}"

falla() { echo "ERROR: $*" >&2; exit 1; }
es_g() { [[ "$1" =~ ^G[A-Z2-7]{55}$ ]] || falla "«$1» no es una cuenta G…"; }
pide() { [ -n "${!1:-}" ] || falla "falta la variable $1"; es_g "${!1}"; }

simula() { # stdin XDR → XDR ensamblado
  stellar tx simulate "${NETARGS[@]}" --source-account "$1" --instruction-leeway "$MARGEN"
}

cmd_manager() {
  [ $# -eq 5 ] || falla "uso: manager <cuenta-manager> <G1> <G2> <G3> <archivo>"
  local mgr="$1" out="$5"; es_g "$mgr"
  local g; for g in "$2" "$3" "$4"; do es_g "$g"; [ "$g" != "$mgr" ] || falla "un firmante no puede ser la propia cuenta manager"; done
  [ "$(printf '%s\n' "$2" "$3" "$4" | sort -u | wc -l | tr -d ' ')" = 3 ] || falla "los 3 firmantes deben ser distintos"
  # op add no recalcula la comisión: se fija la de las 4 operaciones desde el inicio.
  stellar tx new set-options --build-only "${NETARGS[@]}" --source-account "$mgr" \
    --inclusion-fee "${COMISION:-2000}" --signer "$2" --signer-weight 1 \
    | stellar tx op add set-options "${NETARGS[@]}" --source-account "$mgr" --signer "$3" --signer-weight 1 \
    | stellar tx op add set-options "${NETARGS[@]}" --source-account "$mgr" --signer "$4" --signer-weight 1 \
    | stellar tx op add set-options "${NETARGS[@]}" --source-account "$mgr" \
        --master-weight 0 --low-threshold 3 --med-threshold 3 --high-threshold 3 >"$out"
  echo "Listo: $out (sin firmar). Revísalo con: revisar $out $mgr $2 $3 $4"
}

cmd_vault() {
  [ $# -eq 1 ] || falla "uso: PAGA=… MANAGER=… EMERGENCIA=… REBALANCE=… COMISIONES=… vault <archivo>"
  local v; for v in PAGA MANAGER EMERGENCIA REBALANCE COMISIONES; do pide "$v"; done
  local usdc
  usdc="$(stellar contract invoke --quiet "${NETARGS[@]}" --id "$STRATEGY" --source-account "$PAGA" --send=no -- asset | tr -d '"')"
  local args=(--roles "{\"0\":\"$EMERGENCIA\",\"1\":\"$COMISIONES\",\"2\":\"$MANAGER\",\"3\":\"$REBALANCE\"}"
    --vault_fee 0
    --assets "[{\"address\":\"$usdc\",\"strategies\":[{\"address\":\"$STRATEGY\",\"name\":\"USDC Blend Strategy\",\"paused\":false}]}]"
    --soroswap_router "$ROUTER"
    --name_symbol '{"name":"SEYF USDC","symbol":"SEYFUSDC"}'
    --upgradable false)
  echo "USDC del vault (de la estrategia): $usdc"
  echo "Dirección que tendrá el vault según la simulación: $(stellar contract invoke --quiet "${NETARGS[@]}" \
    --id "$FACTORY" --source-account "$PAGA" --send=no -- create_defindex_vault "${args[@]}")"
  stellar contract invoke --quiet "${NETARGS[@]}" --id "$FACTORY" --source-account "$PAGA" --build-only \
    -- create_defindex_vault "${args[@]}" | simula "$PAGA" >"$1"
  echo "Listo: $1 (sin firmar). Lo firma y envía la cuenta PAGA ($PAGA)."
}

cmd_invocar() {
  [ $# -ge 3 ] || falla "uso: MANAGER=… invocar <archivo> <contrato> <función> [args…]"
  pide MANAGER
  local out="$1" id="$2"; shift 2
  stellar contract invoke --quiet "${NETARGS[@]}" --id "$id" --source-account "$MANAGER" --build-only \
    -- "$@" | simula "$MANAGER" >"$out"
  echo "Listo: $out (sin firmar). Necesita las 3 firmas."
}

cmd_revisar() {
  [ $# -ge 1 ] || falla "uso: revisar <archivo> [G… conocidas]"
  local f="$1"; shift
  [ -s "$f" ] || falla "no existe $f"
  echo "Red: $RED"
  echo "Hash: $(stellar tx hash "${NETARGS[@]}" <"$f")"
  stellar tx decode <"$f" | python3 -c '
import json, sys, base64
known = sys.argv[1:]
d = json.load(sys.stdin)
env = d.get("tx") or d.get("tx_v0") or d.get("tx_fee_bump")
tx = env["tx"]
print("Origen:", tx.get("source_account"))
print("Secuencia:", tx.get("seq_num"), "| comisión máx (stroops):", tx.get("fee"))
cond = tx.get("cond")
tb = (cond.get("time") or (cond.get("v2") or {}).get("time_bounds")) if isinstance(cond, dict) else None
print("Válida hasta (unix):", tb.get("max_time") if tb else "sin límite de tiempo")
def limpio(x):
    if isinstance(x, dict): return {k: limpio(v) for k, v in x.items() if v is not None}
    if isinstance(x, list): return [limpio(v) for v in x]
    return x
ops = tx.get("operations", [])
print(f"Operaciones ({len(ops)}):")
for op in ops:
    body = limpio(op.get("body"))
    src = op.get("source_account")
    print("  ·", json.dumps(body, ensure_ascii=False)[:2000] + (f"  [origen {src}]" if src else ""))
sigs = env.get("signatures", [])
def hint(g):
    raw = base64.b32decode(g)
    return raw[1:33][-4:].hex()
names = {hint(g): g for g in known}
print(f"Firmas ({len(sigs)}):")
for s in sigs:
    h = s.get("hint")
    print("  ·", names.get(h, f"hint {h} (desconocida)"))
' "$@"
}

cmd_firmar() {
  [ $# -eq 2 ] || falla "uso: firmar <archivo> <identidad> | firmar <archivo> --ledger"
  local f="$1" tmp; tmp="$(mktemp)"
  if [ "$2" = --ledger ]; then
    stellar tx sign "${NETARGS[@]}" --sign-with-ledger <"$f" >"$tmp"
  else
    stellar tx sign "${NETARGS[@]}" --sign-with-key "$2" <"$f" >"$tmp"
  fi
  mv "$tmp" "$f"
  echo "Firmado. Pasa $f al siguiente firmante (el archivo firmado no es secreto)."
}

cmd_enviar() {
  [ $# -eq 1 ] || falla "uso: enviar <archivo>"
  local exp=public; [ "$RED" = testnet ] && exp=testnet
  stellar tx send "${NETARGS[@]}" <"$1" 2>/dev/null | python3 -c '
import json, sys
d = json.load(sys.stdin)
print("Estado:", d.get("status"))
h = d.get("tx_hash")
print("Hash:", h)
print("https://stellar.expert/explorer/" + sys.argv[1] + "/tx/" + str(h))
sys.exit(0 if d.get("status") == "SUCCESS" else 1)
' "$exp" || falla "la red no aceptó la transacción (corre: stellar tx send con --verbose para ver el detalle)"
}

[ $# -ge 1 ] || { sed -n '2,32p' "$0"; exit 1; }
c="$1"; shift
case "$c" in
  manager|vault|invocar|revisar|firmar|enviar) "cmd_$c" "$@" ;;
  *) falla "comando desconocido: $c" ;;
esac
