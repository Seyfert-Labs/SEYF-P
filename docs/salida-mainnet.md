# Salida a mainnet: vault propio y `seyf_advance` nuevo

Orden de los pasos, comandos y comprobaciones para las tareas 1.10 a 1.18, 2.08
y 2.09. En mainnet firman solo las personas, cada una en su computadora. La
herramienta arma y simula; nunca guarda llaves. Detalle de la firma 3 de 3:
[`multisig-manager.md`](multisig-manager.md).

Regla para todos los pasos: `revisar` antes de `firmar`. Si algo no coincide con
esta guía, no se firma. Las direcciones salen de
[`soroban/DEPLOYMENTS.md`](../soroban/DEPLOYMENTS.md) o de la persona dueña de la
cuenta, nunca del historial de transacciones.

## 0. Antes de empezar

| Falta | Quién lo aporta |
| --- | --- |
| Tres cuentas `G…` de firmantes, con la frase anotada en papel | cada firmante |
| Cuentas de emergencia, rebalance y comisiones del vault | decisión del equipo |
| Días de gracia (`GRACIA`) | decisión del equipo |
| Cuenta que paga (`PAGA`) con 45 XLM y 8 USDC | quien despliega |
| Cuenta nueva para el Manager, con 5 XLM | quien despliega |

Costo máximo simulado en mainnet el 26 de diciembre de 2026: subir el wasm,
31.3 XLM; crear el vault, 0.56 XLM. El resto de los pasos cuesta centésimas.

```bash
export RED=mainnet
export RPC_URL=<proveedor de RPC>
export PAGA=<G que paga>  MANAGER=<G de la cuenta Manager>
export FIRMANTES="<G1> <G2> <G3>"
export EMERGENCIA=<G>  REBALANCE=<G>  COMISIONES=<G>
export GRACIA=<días>
```

Compilar y anotar el hash. Debe ser el mismo que el ensayado en testnet:
`dced6469f9eb18b77098fddb5d2f8afa94250bcb76702d527260fdbfceed386e` (Stellar CLI
30.0.1).

```bash
(cd soroban && cargo test --locked && stellar contract build --locked --package seyf-advance)
export WASM=$PWD/soroban/target/wasm32v1-none/release/seyf_advance.wasm
shasum -a 256 "$WASM"
```

## 1. Cuenta Manager 3 de 3 (tarea 1.10)

```bash
bash scripts/multisig.sh manager $MANAGER $FIRMANTES manager.xdr
bash scripts/multisig.sh revisar manager.xdr
bash scripts/multisig.sh firmar manager.xdr <identidad de la cuenta Manager>
bash scripts/multisig.sh enviar manager.xdr
```

En zsh, escribir las tres `G…` en lugar de `$FIRMANTES`: zsh no separa la variable.

**No se puede deshacer.** Cada firmante lee su propia `G…` en la salida de
`revisar` y confirma que la tiene en su computadora antes de que se envíe.

## 2. Vault propio (tarea 1.11)

```bash
bash scripts/multisig.sh vault vault.xdr      # imprime la dirección que tendrá
bash scripts/multisig.sh revisar vault.xdr
bash scripts/multisig.sh firmar vault.xdr <identidad de PAGA>
bash scripts/multisig.sh enviar vault.xdr
export VAULT=<C… que imprimió el primer comando>
bash scripts/multisig.sh verificar
```

`verificar` termina en `Todo coincide.` o el proceso se detiene aquí. Si la
simulación se repite, la dirección cambia: vale la del archivo que se envió.

## 3. `seyf_advance` (tarea 1.12)

```bash
bash scripts/multisig.sh wasm wasm.xdr
bash scripts/multisig.sh firmar wasm.xdr <identidad de PAGA>
bash scripts/multisig.sh enviar wasm.xdr

bash scripts/multisig.sh advance advance.xdr  # imprime parámetros y dirección
bash scripts/multisig.sh revisar advance.xdr
bash scripts/multisig.sh firmar advance.xdr <identidad de PAGA>
bash scripts/multisig.sh enviar advance.xdr
export ADVANCE=<C… que imprimió advance>
bash scripts/multisig.sh verificar
```

El Manager queda como admin. Topes: 1 USDC de adelanto por usuario, 2 USDC en
total y 100 USDC de ahorro bloqueado por usuario (`MAX_BLOQUEADO`). La lista de
usuarios queda apagada, como en el contrato de octubre: con ella encendida
(`LISTA=true`) cada alta pide las tres firmas.

## 4. Ciclo completo por CLI (tareas 1.11 y 1.13)

`PAGA` hace de usuario. Cambiar `<yo>` por su identidad en `stellar keys`.

```bash
STRATEGY=CDB2WMKQQNVZMEBY7Q7GZ5C7E7IAFSNMZ7GGVD6WKTCEWK7XOIAVZSAP
llama() { stellar contract invoke --id "$1" --rpc-url "$RPC_URL" \
  --network-passphrase 'Public Global Stellar Network ; September 2015' \
  --source-account <yo> --send=yes --instruction-leeway 2000000 --inclusion-fee 10000 -- "${@:2}"; }

llama $ADVANCE fund_treasury --from $PAGA --amount 20000000                 # 2 USDC
llama $VAULT deposit --amounts_desired '["50000000"]' --amounts_min '["50000000"]' --from $PAGA --invest false

# Primer rebalance a Blend: 4 USDC. Lo firma la cuenta REBALANCE.
MANAGER=$REBALANCE bash scripts/multisig.sh invocar rebalance.xdr $VAULT rebalance \
  --caller $REBALANCE --instructions "[{\"Invest\":[\"$STRATEGY\",\"40000000\"]}]"
bash scripts/multisig.sh revisar rebalance.xdr
bash scripts/multisig.sh firmar rebalance.xdr <identidad de REBALANCE>
bash scripts/multisig.sh enviar rebalance.xdr

llama $ADVANCE open_advance --user $PAGA --shares 25000000 --term_days 30 \
  --min_advance 1 --max_advance 10000000 --grace_days $GRACIA
llama $ADVANCE repay --user $PAGA
llama $VAULT balance --id $PAGA                                             # acciones para el retiro
llama $VAULT withdraw --withdraw_shares <acciones> --min_amounts_out '["<99.5 % de las acciones>"]' --from $PAGA
```

Guardar el enlace de cada transacción: es la evidencia de la 1.13. En el primer
depósito el vault retiene 1 000 unidades (0.0001 USDC) para siempre.

## 5. Simulacro de pausa (tarea 1.15)

```bash
bash scripts/multisig.sh invocar pausa.xdr $ADVANCE pause     # firman los tres
bash scripts/multisig.sh enviar pausa.xdr
bash scripts/multisig.sh invocar reanudar.xdr $ADVANCE unpause # armar después de enviar la pausa
```

Los tres deben estar localizables a la vez: entre los dos envíos no se pueden
abrir adelantos. `verificar` al final debe decir `en pausa: false`.

## 6. Cambio de la API, el keeper y la web (tareas 1.16, 1.18, 2.08 y 2.09)

1. `soroban/DEPLOYMENTS.md`: direcciones, parámetros y transacciones.
2. **API**, en el entorno `production` de Railway: `STELLAR_NETWORK=mainnet`,
   `VAULT_CONTRACT`, `ADVANCE_CONTRACT`, `SOROBAN_RPC_URL`, `BETA_ALLOWLIST` y
   llaves nuevas. Con eso, el ciclo por la API (2.09).
3. **Keeper y monitor**, en las variables de GitHub y de Railway:
   `NEXT_PUBLIC_STELLAR_ADVANCE_CONTRACT` y `KEEPER_START_LEDGER` (el ledger del
   despliegue). El contrato de octubre no tenía adelantos abiertos el 26 de
   diciembre; comprobar que `outstanding` siga en 0 antes de cambiarlo.
4. **Web**, en Vercel: `NEXT_PUBLIC_DEFINDEX_VAULT_USDC` y
   `NEXT_PUBLIC_STELLAR_ADVANCE_CONTRACT`, y `DEFINDEX_VAULT_USDC_ANTERIOR` con
   el vault que se deja. Con esa variable, quien tenga ahorro en Meru ve en Inicio
   la tarjeta "Tu ahorro anterior" y puede retirarlo; el sponsor paga ese retiro y
   nada más de ese vault. El acceso con Pollar se conserva mientras haya saldo ahí.
5. Corte de actividad de la landing: `node scripts/advance-checkpoint.mjs` con el
   contrato nuevo.

Las variables `NEXT_PUBLIC_*` se fijan al compilar: después de cambiarlas hay que
volver a desplegar.

## Volver atrás

Hasta el paso 5 la web sigue en el vault y el contrato de octubre: basta con no
continuar. Después del paso 6, se restauran las variables anteriores y se vuelve
a desplegar. Lo depositado en el vault nuevo se retira directo del vault.

## Ensayo en testnet (26 de diciembre de 2026)

Con llaves desechables, `GRACIA=15` y los mismos comandos:

| Paso | Transacción |
| --- | --- |
| Cuenta Manager 3 de 3 | [5ff5d4d9…](https://stellar.expert/explorer/testnet/tx/5ff5d4d9d0ac593ae6de3fe794e5e304ab7bb48a3569602a63098ba061a9f9f9) |
| Vault `CD774SNUKWJRMHFPU2RV6J26BYLWZOZ4XLUEUXQH7ZQ6DITLZDDQIRUK` | [21410710…](https://stellar.expert/explorer/testnet/tx/21410710da708d8398595284a06424b5590ebbfea4806bd53a872234a77ddf0f) |
| Subir el wasm | [db367c11…](https://stellar.expert/explorer/testnet/tx/db367c1135252e01305f290c83cc01a068703aa481348beb62380dd382e1028c) |
| `seyf_advance` `CCTQPRRTN7KKVMJO755Y4IFAP5KZDMUQL3JMCCPKIUJWTK7YOY5T2ZJN` | [b141536e…](https://stellar.expert/explorer/testnet/tx/b141536ef7571c51ddc1aa752099d0f5738b631f3921bff6963c63bb326f947f) |
| `pause` con 3 firmas (con 2 no entró) | [87568583…](https://stellar.expert/explorer/testnet/tx/87568583ec5c1d6a9b32490f111144d3a659a66774750e790f70ad1452248204) |
| `unpause` con 3 firmas | [978aebd1…](https://stellar.expert/explorer/testnet/tx/978aebd11fb0fd4184731a2bb3ace132ec220c4fda55bd8d586da75e60e540fb) |
| `fund_treasury` | [6d9e153b…](https://stellar.expert/explorer/testnet/tx/6d9e153bf847a37f0f35643cf77964dcd373083328d0cec5c60fd59700baf14e) |
| Depósito | [b4df703d…](https://stellar.expert/explorer/testnet/tx/b4df703deefe3b9aeafcd84713cd79c660d93d38b3a4ba001abce3d73ba1f57b) |
| Rebalance a Blend | [0a60b01a…](https://stellar.expert/explorer/testnet/tx/0a60b01a5857c811a42fddf1758b5301d0c51b25238b9649162e3b99f44c8c8a) |
| `open_advance` a 30 días | [f94ddf99…](https://stellar.expert/explorer/testnet/tx/f94ddf99c52ae3474b05cb58c2f1d37ca62c1780a4aa0eaf74190ecb2f914c8b) |
| `repay` | [051f8272…](https://stellar.expert/explorer/testnet/tx/051f8272fdaa3580353be2ca47babd1ce723dc76d4d759308e7ce5843b3afbbc) |
| Retiro total | [db8aaeab…](https://stellar.expert/explorer/testnet/tx/db8aaeab5b7619e95862a79308c6cafc991c7c3f140fbad40f1ae64d9d8ecba2) |

`verificar` dio `Todo coincide.` y, con otros días de gracia, señaló la
diferencia. En mainnet solo se simularon la creación del vault y la subida del
wasm: nada se firmó ni se envió.
