# Manager multifirma del vault: cómo se firma

El Manager del vault DeFindex propio es una cuenta `G…` con tres firmantes de
peso 1, umbrales 3/3/3 y la llave maestra en 0: **toda acción del Manager
necesita las tres firmas**. Los firmantes se pueden cambiar después con una
transacción `set_options` firmada 3 de 3, sin tocar el vault (que no se puede
actualizar). Así se pasa de llaves de software a Ledger cuando lleguen.

Herramienta: `scripts/multisig.sh` (bash; en Windows, WSL o Git Bash). Nunca
guarda llaves ni firma por su cuenta. Cada firmante firma en su propia
computadora y pasa el archivo al siguiente. Un XDR firmado no es secreto.

## 1. Cada firmante: su llave

```bash
stellar keys generate seyf-tmp
stellar keys secret seyf-tmp --phrase        # anotar las 24 palabras en papel
stellar keys add seyf-manager-NOMBRE --secure-store   # pide la frase
stellar keys rm seyf-tmp
stellar keys public-key seyf-manager-NOMBRE  # la G… que se comparte
```

Sin la frase en papel, perder la computadora deja trabado el 3 de 3.

## 2. Crear la cuenta Manager (una vez)

Quien la crea genera una llave nueva para la cuenta, la fondea con unos XLM y
arma la transacción que agrega a los tres firmantes y apaga la llave maestra:

```bash
bash scripts/multisig.sh manager <G-manager> <G1> <G2> <G3> manager.xdr
bash scripts/multisig.sh revisar manager.xdr <G-manager> <G1> <G2> <G3>
bash scripts/multisig.sh firmar manager.xdr <identidad-de-la-cuenta-manager>
bash scripts/multisig.sh enviar manager.xdr
```

Revisar antes de firmar: cuatro operaciones, las tres `G…` correctas con peso
1 y la última con `master_weight` 0 y umbrales 3. Una `G…` mal escrita deja la
cuenta inservible.

## 3. Crear el vault

```bash
PAGA=<G que paga> MANAGER=<G-manager> EMERGENCIA=<G> REBALANCE=<G> COMISIONES=<G> \
  bash scripts/multisig.sh vault vault.xdr
bash scripts/multisig.sh revisar vault.xdr
bash scripts/multisig.sh firmar vault.xdr <identidad de PAGA>
bash scripts/multisig.sh enviar vault.xdr
```

El comando imprime la dirección que tendrá el vault según la simulación.
Después se comprueba con `get_manager`.

## 4. Una acción del Manager (rebalance, unpause_strategy, roles…)

```bash
MANAGER=<G-manager> bash scripts/multisig.sh invocar accion.xdr <vault> <función> [args…]
# cada firmante, en su computadora:
bash scripts/multisig.sh revisar accion.xdr <G1> <G2> <G3>
bash scripts/multisig.sh firmar accion.xdr seyf-manager-NOMBRE   # o: firmar accion.xdr --ledger
# el último:
bash scripts/multisig.sh enviar accion.xdr
```

Con menos de tres firmas la red responde `TxBadAuth`. Si mientras se juntan
las firmas la cuenta Manager envía otra transacción, la secuencia cambia y hay
que volver a armar el archivo.

## Mainnet

`RED` vale `mainnet` por defecto y exige `RPC_URL` (SDF no corre RPC público
de mainnet). Las direcciones de la factory, la estrategia USDC de Blend y el
router salen de `public/mainnet.contracts.json` de `paltalabs/defindex` y
`soroswap/core`; se pueden sobrescribir con `FACTORY`, `STRATEGY` y `ROUTER`.
En mainnet firman solo las personas.

## Ensayo en testnet (18 de diciembre de 2026)

Con llaves desechables y `RED=testnet`:

| Paso | Resultado |
|---|---|
| Cuenta Manager 3 de 3 | [dd8a6897…](https://stellar.expert/explorer/testnet/tx/dd8a689754a2ae3f46c4b5d9f35014b5c9d37fab24ebb04cffd6c0ed69b80441): tres firmantes de peso 1, umbrales 3/3/3, maestra en 0 |
| Vault creado con ese Manager | [53a571d6…](https://stellar.expert/explorer/testnet/tx/53a571d67813da1e8740f90fad138fce777c87bf87f8c80648f298f3da750a7c), `CAYGZOWYH47OEXENSLY5U6OCF555AWUWDZX5L44AEURPXHHQ3OVCSU6T` (la dirección que predijo la simulación) |
| `set_emergency_manager` con 2 firmas | `TxBadAuth` |
| La misma acción con 3 firmas | [178930c9…](https://stellar.expert/explorer/testnet/tx/178930c9c37ed2d4b065136ac38267171ba0094b6b1e6cb301f267b458e91ea1) |

Sin probar: `firmar --ledger` (no había Ledger a la mano).
