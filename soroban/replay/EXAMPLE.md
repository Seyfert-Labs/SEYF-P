# Cotizar antes del primer rebalance y abrir después

[AdelantoScreen](../../src/components/retiro/AdelantoScreen.tsx) usa el adelanto
cotizado como mínimo. La prueba unitaria en `seyf_advance` simula que el vault
pierde una unidad. Este ejemplo comprueba de dónde puede salir esa diferencia
con los contratos y la posición de Blend de mainnet.

En el ledger 66 271 180 (protocolo 30), al depositar 5 USDC e invertir 4 como
en la [salida a mainnet](../../docs/salida-mainnet.md), quedaron 10 000 001
unidades libres y 39 999 998 invertidas. Para aislar el redondeo dejamos al
usuario 21 900 000 unidades de participación y cotizamos a 30 días con el
APY de la beta (50 puntos básicos en [multisig.sh](../../scripts/multisig.sh))
y sin días de gracia.

| Momento | Valor en unidades de USDC | Adelanto en unidades de USDC |
| --- | ---: | ---: |
| Antes de invertir | 21 900 000 | 9 000 |
| Después | 21 899 999 | 8 999 |

Una unidad equivale a 0,0000001 USDC. El mínimo anterior da `AdvanceBelowMin`
sin abrir una posición ni mover fondos. Al volver a cotizar se pagan 8 999
unidades y el repago devuelve las participaciones.

## Repetir con otro wasm antes de una salida

Desde `soroban/`, con las herramientas del CI de contratos y el directorio
`target` predeterminado, prepara una captura local una sola vez.

```sh
stellar contract build --locked
cargo run --locked --manifest-path replay/Cargo.toml --features capture -- target/wasm32v1-none/release/seyf_advance.wasm replay/blend.json
```

Kanatoko lee el RPC público de mainnet. La captura puede ejecutar el escenario varias
veces. Guárdala localmente. Para comparar cambios de `seyf_advance`, recompila
el contrato y reutiliza el mismo archivo sin RPC.

```sh
cargo run --locked --offline --manifest-path replay/Cargo.toml -- target/wasm32v1-none/release/seyf_advance.wasm replay/blend.json
```

Para actualizar el estado usa otra ruta. Una captura nueva lee el ledger actual
y el redondeo puede variar. Si la cotización no baja, el ejemplo lo indica y
falla porque falta la condición del caso. La prueba unitaria sigue siendo
reproducible con `cargo test --locked`.

El vault se crea localmente con la fábrica de DeFindex. El wasm de SEYF,
las cuentas y los fondos son locales. Se simulan las autorizaciones y no se
envían transacciones. El ejemplo usa su propio Cargo.lock para mantener el
SDK 29 y las dependencias de los contratos sin cambios. Si cambia el protocolo
de mainnet, comprueba la compatibilidad de Kanatoko antes de volver a capturar.
