# SEYF — contratos Soroban

## `seyf_advance`

Adelanto del rendimiento de un vault USDC de **DeFindex**. El usuario bloquea en el contrato
acciones del vault que ya tiene (siguen rindiendo) y recibe hoy, en USDC, el rendimiento de un
plazo. El adelanto sale de la **tesorería del contrato** (su saldo de USDC), nunca del capital del
usuario. Plan: [`hackmeridian-12h.md`](https://github.com/Seyfert-Labs/SEYF-P/blob/9ce4fdf/docs/historico/hackmeridian-12h.md) (commit `9ce4fdf`), §Contrato tesorería del adelanto.

- **Adelanto:** A = floor(V × `apy_bps` × días / (10 000 × 365)), con tope de LTV
  (`max_advance_bps`), por usuario (`per_user_cap`) y global (`global_cap`).
- **Dos salidas:** `repay` devuelve A a la tesorería y desbloquea todas las acciones. Si no,
  `settle` (cualquiera, keeper incluido) procede solo cuando V_now ≥ V_open + A: retira del
  vault techo(A × acciones / V_now) acciones (≥ A en USDC) hacia la tesorería y devuelve el resto
  al usuario.
- **Cierre con acciones (versión de diciembre, solo en testnet):** `close_with_shares` cierra la
  posición cuando el usuario quiera, sin mover USDC: la tesorería se queda con techo(A × acciones /
  V_now) y devuelve el resto. Si los parámetros fijan días de gracia, `settle_expired` hace lo mismo
  al vencer. El vencimiento y el máximo de acciones cobrables (`max_advance_bps`) quedan fijos al abrir.
- **La pausa solo frena `open_advance`.** Las cuatro salidas y la tesorería siguen funcionando.
- **`global_cap`** cubre los adelantos abiertos más las acciones cobradas que faltan por canjear.

| Función | Quién | Qué hace |
|---|---|---|
| `quote(shares, term_days)` | lectura | `(V, A)` con todos los topes; falla igual que `open_advance` |
| `open_advance(user, shares, term_days, min_advance, max_advance, grace_days)` | usuario | bloquea las acciones y paga A desde la tesorería; `grace_days` debe ser el vigente en `params` |
| `repay(user)` | usuario | devuelve A y recupera todas sus acciones (también en pausa) |
| `settle(user)` | cualquiera | cierra la posición cuando el rendimiento cubre A (también en pausa) |
| `close_with_shares(user, max_shares_kept)` | usuario | paga A con acciones y recupera el resto (también en pausa) |
| `settle_expired(user)` | cualquiera | igual que la anterior, una vez pasado `expires_at`; con `expiry_grace_days` = 0 no existe vencimiento |
| `position(user)` / `unlock_status(user)` | lectura | posición; `(V_now, V_open + A)` |
| `treasury()` / `outstanding()` / `treasury_shares()` | lectura | saldo libre de USDC; adelantos vivos; acciones cobradas por la tesorería |
| `fund_treasury(from, amount)` | cualquiera | aporta USDC a la tesorería |
| `withdraw_treasury(to, amount)` | admin | retira del saldo libre; las acciones bloqueadas no salen por aquí |
| `redeem_treasury_shares(shares, min_received)` / `withdraw_treasury_shares(to, shares)` | admin | canjea por USDC, o retira, solo las acciones cobradas |
| `set_params` / `pause` / `unpause` / `set_allowed` | admin | parámetros, pausa y lista de permitidos |
| `propose_admin` / `accept_admin` | admin / admin nuevo | cambio de admin en dos pasos |

Sin `upgrade`: un cambio se publica con un despliegue nuevo.

### Desarrollo

```bash
cd soroban
cargo test                    # 30 pruebas (vault simulado con la forma de DeFindex)
stellar contract build        # → target/wasm32v1-none/release/seyf_advance.wasm (Stellar CLI 28.1)
```

El contrato compila con `soroban-sdk` 29.0.1 (línea de Protocol 29). Mainnet pasó a Protocol 30 el
23-nov-2026 y el contrato desplegado siguió respondiendo (lecturas del 6-dic-2026, #105). Subir a
`soroban-sdk` 30 cambia el wasm y se revisa aparte.
CI: `.github/workflows/contracts.yml` corre las pruebas, compila el wasm y lo sube como artefacto.

### Despliegues

Mainnet: `CCZ77VBEZZIRBK3Z7RO4W227764G76ILXKO664R622FOSJTE7BX4CWXH` sobre el vault Meru de
DeFindex, con la versión de octubre: `open_advance` de cuatro argumentos, sin cierre con acciones. Testnet, mainnet y el ciclo con hashes: [`DEPLOYMENTS.md`](DEPLOYMENTS.md).

### Beta en mainnet

- Sin auditoría: topes bajos (beta: 1 USDC por usuario, 2 USDC en total), lista de permitidos
  encendida y pausa disponible.
- `apy_bps` lo fija el admin con el APY medido del vault.
- El vault debe ser de **un solo activo** y ese activo debe ser el `asset` del constructor.

`seyf-lock`, el contrato anterior (desbloqueo por fecha), queda archivado en la rama
`archive/seyf-lock`.

## Licencia

MIT, © 2026 Seyfert Labs ([`LICENSE`](../LICENSE) en la raíz). Cada crate lo declara en su
`Cargo.toml` (`license = "MIT"`). Sin auditoría y sin garantía.
