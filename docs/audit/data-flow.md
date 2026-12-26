# Flujo de dinero de `seyf_advance`

Cómo se mueven el USDC y las acciones del vault en la versión de diciembre de 2026, la que está en
`meridian`. Hoy está desplegada solo en testnet: direcciones y transacciones en
[`soroban/DEPLOYMENTS.md`](../../soroban/DEPLOYMENTS.md). El diagrama de la versión de mainnet
(octubre) está en [`docs/contracts.md`](../contracts.md).

## Quién tiene qué

| Lugar | Qué guarda | Quién puede moverlo |
| --- | --- | --- |
| Cuenta del usuario | Su USDC y sus acciones libres del vault | Solo el usuario, con su firma |
| Vault de DeFindex | El USDC ahorrado, invertido en Blend | Quien tenga acciones retira su parte |
| `seyf_advance`: acciones bloqueadas | Las acciones de quien tiene un adelanto abierto | Solo las reglas de cierre; el admin no puede retirarlas |
| `seyf_advance`: tesorería | USDC para pagar adelantos y acciones cobradas al cerrar | Paga adelantos; el admin retira solo el saldo libre |

El ahorro no pasa por SEYF: el usuario deposita y retira directamente en el vault.

## Diagrama

```mermaid
flowchart TB
    U["Usuario"]
    V["Vault de DeFindex"]
    B["Blend"]
    subgraph C["Contrato seyf_advance"]
        L["Acciones bloqueadas"]
        T["Tesorería"]
    end
    F["Quien fondea"]
    A["Admin"]

    U -->|"1. Deposita USDC"| V
    V -->|"Acciones"| U
    V <-->|"Invierte y retira"| B
    F -->|"USDC (fund_treasury)"| T
    U -->|"2. Bloquea acciones (open_advance)"| L
    T -->|"2. Paga el adelanto en USDC"| U
    U -->|"3a. Devuelve el adelanto (repay)"| T
    L -->|"3. Regresan las acciones"| U
    L -->|"3b. Rendimiento, vía el vault (settle)"| T
    L -->|"3c. Acciones que valen el adelanto (close_with_shares, settle_expired)"| T
    T -->|"Saldo libre"| A
    V -->|"4. Retira USDC"| U
```

## Paso a paso

| Paso | Firma | Qué se mueve |
| --- | --- | --- |
| Depósito en el vault | Usuario | USDC del usuario al vault; el usuario recibe acciones |
| `open_advance` | Usuario | Acciones del usuario al contrato; USDC de la tesorería al usuario. Si algo falla, no se mueve nada |
| `repay` | Usuario | El adelanto en USDC vuelve a la tesorería; regresan todas las acciones |
| `settle` | Cualquiera | Procede cuando el valor actual cubre el valor inicial más el adelanto. El contrato retira del vault las acciones que valen el adelanto y devuelve el resto |
| `close_with_shares` | Usuario | La tesorería conserva las acciones que valen el adelanto, hasta el máximo que firmó el usuario; el resto regresa. No se mueve USDC |
| `settle_expired` | Cualquiera | El mismo cálculo, solo si el adelanto se abrió con vencimiento y ya pasó la fecha |
| Retiro del vault | Usuario | El usuario entrega acciones libres y recibe USDC |

`repay`, `settle`, `close_with_shares` y `settle_expired` funcionan con el contrato en pausa. La
pausa solo impide abrir adelantos.

## Si el rendimiento no cubre el adelanto

`settle` se rechaza y las acciones siguen bloqueadas y rindiendo. El usuario puede salir cuando
quiera con `repay`, o con `close_with_shares`. Si el adelanto tiene vencimiento, `settle_expired`
lo cierra después de esa fecha.

En los dos cierres con acciones, la parte que conserva la tesorería puede salir del ahorro inicial,
porque el rendimiento no alcanzó. Esa parte nunca supera el porcentaje máximo (`max_advance_bps`)
vigente cuando se abrió el adelanto; si haría falta más, el cierre se rechaza.

## Movimientos de la tesorería

| Función | Quién | Qué hace |
| --- | --- | --- |
| `fund_treasury` | Cualquiera | Aporta USDC |
| `withdraw_treasury` | Admin | Retira USDC del saldo libre |
| `redeem_treasury_shares` | Admin | Cambia por USDC las acciones que son de la tesorería |
| `withdraw_treasury_shares` | Admin | Envía a otra cuenta las acciones que son de la tesorería |
