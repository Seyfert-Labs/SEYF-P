#!/usr/bin/env bash
# Arma, revisa, firma y envía las transacciones del Manager multifirma del vault
# y del despliegue de seyf_advance (tareas 1.10 a 1.12). El script NO guarda llaves ni firma por su cuenta: cada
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
#   wasm <archivo>
#       Sube el wasm de seyf_advance (WASM=ruta, compilado con --locked). Lee PAGA.
#   advance <archivo>
#       Despliega seyf_advance con el Manager como admin. Lee PAGA, MANAGER, VAULT,
#       WASM y GRACIA (días de gracia); los topes son los de la beta: 1 y 2 USDC.
#       Opcionales: LISTA (false) y MAX_BLOQUEADO (100 USDC, en unidades de 7 decimales).
#   verificar
#       Solo lectura: compara la cuenta Manager, el vault y seyf_advance con lo
#       esperado. Lee MANAGER, FIRMANTES ("G1 G2 G3"), VAULT, EMERGENCIA, REBALANCE,
#       COMISIONES y, si ya existe el contrato, ADVANCE y GRACIA.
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
    HORIZON=https://horizon.stellar.org
    [ -n "${RPC_URL:-}" ] || { echo "ERROR: en mainnet define RPC_URL (SDF no corre RPC público)." >&2; exit 1; }
    ;;
  testnet)
    FACTORY="${FACTORY:-CDSCWE4GLNBYYTES2OCYDFQA2LLY4RBIAX6ZI32VSUXD7GO6HRPO4A32}"
    STRATEGY="${STRATEGY:-CALLOM5I7XLQPPOPQMYAHUWW4N7O3JKT42KQ4ASEEVBXDJQNJOALFSUY}"
    ROUTER="${ROUTER:-CCJUD55AG6W5HAI5LRVNKAE5WDP5XGZBUDS5WNTIVDU7O264UZZE7BRD}"
    PASSPHRASE='Test SDF Network ; September 2015'
    RPC_URL="${RPC_URL:-https://soroban-testnet.stellar.org}"
    HORIZON=https://horizon-testnet.stellar.org
    ;;
  *) echo "ERROR: RED debe ser mainnet o testnet." >&2; exit 1 ;;
esac
NETARGS=(--rpc-url "$RPC_URL" --network-passphrase "$PASSPHRASE")
# Margen de cómputo sobre la simulación (rescue y rebalance tocan Blend).
MARGEN="${MARGEN:-2000000}"
# Tarifa de inclusión (stroops): con la mínima, mainnet puede no aceptar la tx.
INC=(--inclusion-fee "${INCLUSION:-10000}")

falla() { echo "ERROR: $*" >&2; exit 1; }
es_c() { [[ "$1" =~ ^C[A-Z2-7]{55}$ ]] || falla "«$1» no es un contrato C…"; }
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
  stellar contract invoke --quiet "${NETARGS[@]}" --id "$FACTORY" --source-account "$PAGA" "${INC[@]}" --build-only \
    -- create_defindex_vault "${args[@]}" | simula "$PAGA" >"$1"
  echo "Listo: $1 (sin firmar). Lo firma y envía la cuenta PAGA ($PAGA)."
}

cmd_invocar() {
  [ $# -ge 3 ] || falla "uso: MANAGER=… invocar <archivo> <contrato> <función> [args…]"
  pide MANAGER
  local out="$1" id="$2"; shift 2
  stellar contract invoke --quiet "${NETARGS[@]}" --id "$id" --source-account "$MANAGER" "${INC[@]}" --build-only \
    -- "$@" | simula "$MANAGER" >"$out"
  echo "Listo: $out (sin firmar). Necesita las 3 firmas."
}

lee() { # contrato función args… (simulación, sin firmar)
  stellar contract invoke --quiet "${NETARGS[@]}" --id "$1" --source-account "$MANAGER" --send=no -- "${@:2}"
}
hash_wasm() {
  [ -s "${WASM:-}" ] || falla "define WASM con la ruta de seyf_advance.wasm (stellar contract build --locked)"
  shasum -a 256 "$WASM" | cut -d' ' -f1
}
parametros() { # topes de la beta: 1 USDC por usuario y 2 en total
  # LISTA=true limita quién abre, pero cada alta (set_allowed) pide las 3 firmas.
  case "${LISTA:-false}" in true|false) ;; *) falla "LISTA debe ser true o false" ;; esac
  [[ "${GRACIA:-}" =~ ^[0-9]+$ ]] || falla "define GRACIA con los días de gracia acordados (0 = sin vencimiento)"
  printf '{"apy_bps":50,"max_advance_bps":500,"min_term_days":1,"max_term_days":30,"per_user_cap":"10000000","global_cap":"20000000","max_locked_value":"%s","expiry_grace_days":%s,"allowlist_on":%s}' \
    "${MAX_BLOQUEADO:-1000000000}" "$GRACIA" "${LISTA:-false}"
}

cmd_wasm() {
  [ $# -eq 1 ] || falla "uso: PAGA=… WASM=… wasm <archivo>"
  pide PAGA
  local h; h="$(hash_wasm)"
  stellar contract upload --quiet "${NETARGS[@]}" --wasm "$WASM" --source-account "$PAGA" "${INC[@]}" --build-only \
    | simula "$PAGA" >"$1"
  echo "sha256 del wasm: $h"
  echo "Listo: $1 (sin firmar). Lo firma y envía la cuenta PAGA ($PAGA)."
}

cmd_advance() {
  [ $# -eq 1 ] || falla "uso: PAGA=… MANAGER=… VAULT=… WASM=… GRACIA=… advance <archivo>"
  pide PAGA; pide MANAGER; es_c "${VAULT:-}"
  local h p usdc; h="$(hash_wasm)"; p="$(parametros)"
  [ "$(lee "$VAULT" get_manager | tr -d '"')" = "$MANAGER" ] || falla "MANAGER no es el Manager de ese vault"
  usdc="$(lee "$STRATEGY" asset | tr -d '"')"
  local sal; sal="$(openssl rand -hex 32)"
  stellar contract deploy --quiet "${NETARGS[@]}" --wasm "$WASM" --salt "$sal" --source-account "$PAGA" "${INC[@]}" --build-only \
    -- --admin "$MANAGER" --vault "$VAULT" --asset "$usdc" --params "$p" \
    | simula "$PAGA" >"$1"
  echo "sha256 del wasm: $h"
  echo "Parámetros: $p"
  echo "Dirección que tendrá el contrato: $(stellar contract id wasm "${NETARGS[@]}" --salt "$sal" --source-account "$PAGA")"
  echo "Listo: $1 (sin firmar). Lo firma y envía la cuenta PAGA ($PAGA)."
}

cmd_verificar() {
  pide MANAGER; pide EMERGENCIA; pide REBALANCE; pide COMISIONES; es_c "${VAULT:-}"
  local mal=0
  igual() { # nombre obtenido esperado
    if [ "$2" = "$3" ]; then echo "ok    $1: $2"; else echo "MAL   $1: $2 (se esperaba $3)"; mal=1; fi
  }
  limpio() { lee "$@" | tr -d '"'; }
  local cuenta; cuenta="$(curl -sf "$HORIZON/accounts/$MANAGER")" || falla "la cuenta Manager no existe en $RED"
  igual "firmantes del Manager" "$(python3 -c '
import json, sys
print(" ".join(sorted("%s=%s" % (s["key"], s["weight"]) for s in json.loads(sys.argv[1])["signers"])))' "$cuenta")" \
    "$( { echo "$MANAGER=0"; for g in ${FIRMANTES:?define FIRMANTES con las tres G}; do echo "$g=1"; done; } | LC_ALL=C sort | paste -sd' ' -)"
  igual "umbrales" "$(python3 -c '
import json, sys
t = json.loads(sys.argv[1])["thresholds"]
print(t["low_threshold"], t["med_threshold"], t["high_threshold"])' "$cuenta")" "3 3 3"
  igual "Manager del vault" "$(limpio "$VAULT" get_manager)" "$MANAGER"
  igual "emergencia" "$(limpio "$VAULT" get_emergency_manager)" "$EMERGENCIA"
  igual "rebalance" "$(limpio "$VAULT" get_rebalance_manager)" "$REBALANCE"
  igual "comisiones" "$(limpio "$VAULT" get_fee_receiver)" "$COMISIONES"
  igual "símbolo del vault" "$(limpio "$VAULT" symbol)" "SEYFUSDC"
  # Sin --quiet: con él, la CLI no imprime el error de la simulación.
  local sinup; sinup="$(stellar contract invoke "${NETARGS[@]}" --id "$VAULT" --source-account "$MANAGER" --send=no \
    -- upgrade --new_wasm_hash "$(printf '0%.0s' {1..64})" 2>&1 | grep -o '#126' | head -1 || true)"
  igual "vault no actualizable" "${sinup:-no respondió #126}" "#126"
  if [ -n "${ADVANCE:-}" ]; then
    es_c "$ADVANCE"
    igual "admin de seyf_advance" "$(limpio "$ADVANCE" admin)" "$MANAGER"
    igual "vault de seyf_advance" "$(limpio "$ADVANCE" vault)" "$VAULT"
    igual "activo" "$(limpio "$ADVANCE" asset)" "$(limpio "$STRATEGY" asset)"
    igual "parámetros" "$(lee "$ADVANCE" params | python3 -c 'import json,sys; print(json.dumps(json.load(sys.stdin), sort_keys=True))')" \
      "$(parametros | python3 -c 'import json,sys; print(json.dumps(json.load(sys.stdin), sort_keys=True))')"
    igual "en pausa" "$(lee "$ADVANCE" is_paused)" "false"
  fi
  [ "$mal" = 0 ] || falla "hay diferencias: no sigas hasta aclararlas"
  echo "Todo coincide."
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

[ $# -ge 1 ] || { sed -n '2,/^set -euo/p' "$0" | sed '$d'; exit 1; }
c="$1"; shift
case "$c" in
  manager|vault|invocar|wasm|advance|verificar|revisar|firmar|enviar) "cmd_$c" "$@" ;;
  *) falla "comando desconocido: $c" ;;
esac
