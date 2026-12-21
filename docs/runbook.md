# Runbook de incidentes

Tarea 1.15. Qué hacer cuando algo sale mal en mainnet. Las alertas automáticas
están en [`monitoring.md`](monitoring.md); las direcciones, en
[`soroban/DEPLOYMENTS.md`](../soroban/DEPLOYMENTS.md) (nunca del historial de
transacciones). En mainnet firman solo las personas que tienen cada llave.

## Principios

1. **El dinero del usuario primero.** Ante la duda, se pausa: `pause` solo
   frena adelantos nuevos; `repay`, `settle` y la tesorería siguen funcionando,
   así que nadie queda atrapado.
2. **Contener, luego entender.** Primero se corta el daño (pausar, rotar una
   llave, quitar un despliegue); el análisis viene después.
3. **Rotar antes de limpiar.** Un secreto filtrado se da por comprometido: se
   reemplaza primero y luego se borra de donde se filtró.
4. **Todo queda escrito** en un issue con la etiqueta `incidente`: hora, qué se
   vio, qué se hizo y los hashes.

## Severidad

| Nivel | Ejemplos | Respuesta |
|---|---|---|
| **S1 · fondos en riesgo** | Bug o abuso en `seyf_advance`, llave admin o del Manager comprometida, problema en Blend o en el vault, USDC pierde la paridad | Pausar de inmediato y avisar a todo el equipo; comunicar a usuarios en menos de 1 h |
| **S2 · servicio caído** | La web, la API, el login o el RPC no funcionan; sponsor o keeper sin XLM; llave caliente filtrada | Arreglar en horas; los fondos siguen seguros en la cadena |
| **S3 · degradado** | Keeper lento, adelanto vencido, alerta que no afecta a usuarios | Arreglar en días |

## Primeros 15 minutos

1. Abrir un issue `incidente` con lo que se ve y la hora (UTC).
2. Decidir la severidad. Si es S1: **pausar** (ver abajo) sin esperar a
   entender la causa.
3. Avisar al equipo por el canal interno con el enlace del issue.
4. Revisar las otras alertas abiertas (`alerta`): un incidente suele traer otros.

## Acciones

### Pausar y reanudar `seyf_advance`

Firma la llave admin del contrato.

```bash
# Admin de una sola llave (contrato actual):
stellar contract invoke --network <red> --id <contrato> --source-account <identidad-admin> -- pause
stellar contract invoke --network <red> --id <contrato> --source-account <identidad-admin> -- unpause

# Admin multifirma (contrato nuevo, tareas 1.10 y 1.12):
MANAGER=<G-admin> bash scripts/multisig.sh invocar pausa.xdr <contrato> pause
# cada firmante: revisar y firmar; el último: enviar (docs/multisig-manager.md)
```

Comprobar con `is_paused` (debe dar `true`) y que `open_advance` simulado
responda `Error(Contract, #1)`. El simulacro completo es
`scripts/drill-pausa.sh`.

Con el admin multifirma, juntar tres firmas tarda: para S1 conviene tener a
los tres firmantes localizables.

### Problema en Blend, en el vault o en USDC

- **Vault propio** (después de la 1.11): el Emergency Manager llama `rescue`
  sobre la estrategia. Saca los fondos de Blend al vault y pausa la estrategia;
  los usuarios pueden retirar desde el vault. Reactivar es `unpause_strategy`,
  firmado por el Manager 3 de 3.
- **Meru** (vault actual, de terceros): no controlamos sus roles. Pausar el
  adelanto y recomendar a los usuarios retirar si el riesgo es real.
- En ambos casos: pausar `seyf_advance` para que nadie bloquee acciones nuevas.

### Llave admin del contrato o firmante del Manager comprometido (S1)

- **Admin de una llave:** quien tenga la llave legítima, en este orden:
  `pause`, `withdraw_treasury` del saldo libre a una cuenta segura, y
  `propose_admin` a una cuenta nueva (la nueva hace `accept_admin`). Es una
  carrera con el atacante: hacerlo ya.
- **Un firmante del Manager o del admin multifirma:** con 3 de 3, una sola llave
  robada no alcanza para firmar. Los tres firman un `set_options` que quita la
  llave comprometida y agrega una nueva (`scripts/multisig.sh`).

### Llave caliente filtrada (S2)

| Llave | Dónde vive | Rotar |
|---|---|---|
| Sponsor | Vercel `STELLAR_SPONSOR_SECRET`; Railway `SPONSOR_SECRET` | Cuenta nueva, fondearla, cambiar la variable, redesplegar; pasar el XLM restante de la vieja (`account-merge`). Actualizar `DEPLOYMENTS.md` y `MONITOR_SPONSOR_ACCOUNT` |
| Firma SEP-10 | Vercel `SEP10_SERVER_SECRET`; Railway `SEP10_SERVER_SECRET` | Llave nueva, cambiar la variable y `SIGNING_KEY` en `public/.well-known/stellar.toml` en el mismo despliegue |
| JWT de sesión | Vercel `SEYF_AUTH_JWT_SECRET`; Railway `AUTH_JWT_SECRET` | Valor nuevo (`openssl rand -hex 32`): cierra todas las sesiones |
| Keeper | Secreto de GitHub Actions `KEEPER_SECRET` | Cuenta nueva con poco XLM, cambiar el secreto, `account-merge` de la vieja, actualizar `MONITOR_KEEPER_ACCOUNT` |
| Supabase | Vercel `SUPABASE_SECRET_KEY` | Revocar en el panel de Supabase y poner la nueva |

Si el secreto llegó a git, se rota primero; la limpieza del historial va
después y no sustituye la rotación.

### Sponsor o keeper sin XLM (S2)

Enviar XLM desde una cuenta del equipo a la dirección de `DEPLOYMENTS.md`.
Sin saldo en el sponsor fallan las altas y los envíos patrocinados; sin saldo en
el keeper no se liquidan los adelantos cubiertos.

### Keeper sin correr (S3)

*Actions → Keeper → Run workflow* (primero con `dry_run`). Si el problema es el
RPC, cambiar la variable `SOROBAN_RPC_URL` del repo. Un adelanto cubierto
también lo puede liquidar cualquiera con `settle`.

### RPC caído (S2)

SDF no corre RPC público de mainnet. Cambiar de proveedor en las tres partes:
Vercel `NEXT_PUBLIC_SOROBAN_RPC_URL`, Railway `SOROBAN_RPC_URL` y la variable
`SOROBAN_RPC_URL` del repo (keeper y monitor). Lista de proveedores:
developers.stellar.org/docs/data/apis/rpc/providers.

### La web o la API caídas (S2)

- **Web (Vercel):** *Deployments* → el último despliegue bueno → *Instant
  Rollback*. Confirmar en `www.seyf.app/app`.
- **API (Railway):** *Deployments* → el despliegue anterior → *Redeploy*.
  Confirmar `/health`.
- Los fondos no dependen de la web ni de la API: están en la cadena, y
  `repay` se puede firmar por CLI.

### Login caído (Pollar o Crossmint) (S2)

No se pueden firmar transacciones desde la app. Los fondos siguen en la cadena.
Avisar a los usuarios y al proveedor; no hay acción en los contratos.

### Adelanto vencido (S3)

La alerta `adelanto-vencido` indica que el rendimiento real no cubrió el
adelanto a tiempo. Revisar el APY del vault; si bajó, reducir `apy_bps` con
`set_params` para los adelantos nuevos y ofrecer al usuario `repay`.

## Comunicar a los usuarios

Breve, en español y sin tecnicismos. Nunca «banco». Plantilla:

> Pausamos temporalmente los adelantos de SEYF mientras revisamos [motivo
> general]. Tu ahorro sigue a tu nombre y puedes retirarlo o repagar tu
> adelanto cuando quieras. Te avisamos aquí en cuanto se reanude.

## Después del incidente

En el mismo issue: línea de tiempo, causa, qué funcionó, qué no, y las tareas
para que no se repita. Si se rotó una llave, actualizar `DEPLOYMENTS.md`.

## Simulacro de pausa

`scripts/drill-pausa.sh` pausa, comprueba que `open_advance` da `Paused` (#1),
reanuda y mide el tiempo. Lo corre quien tiene la llave admin:

```bash
ADMIN=<identidad-admin> CONTRATO=<C… de DEPLOYMENTS.md> bash scripts/drill-pausa.sh
```

| Fecha | Red | Pausa | Reanudar | Tiempo total |
|---|---|---|---|---|
| 21-dic-2026 | testnet (`CAIEYSYD…`) | [54e7a927…](https://stellar.expert/explorer/testnet/tx/54e7a92786aa79997eb4f22bb9db8dd83ee35fb5ed20ea22e9a7b929f2e41170) | [26b48d4e…](https://stellar.expert/explorer/testnet/tx/26b48d4eb31084eb5a251e719e25c745441640655442b4609717540764933cc0) | 13 s |
| pendiente | mainnet | | | |

El primer intento en testnet (21-dic) pausó ([2400093c…](https://stellar.expert/explorer/testnet/tx/2400093c8de70c2c107cb22e07fb70d2dff4bb2376ca1dd05d3f4e5c92322c85)) y se detuvo por un error del script al leer la simulación. Se reanudó a mano ([bb2cd695…](https://stellar.expert/explorer/testnet/tx/bb2cd695c08707d6fd8db9f7a37200c78e933b7c740c5199796a70d8f061801e)); desde entonces el script avisa si termina con el contrato pausado.
