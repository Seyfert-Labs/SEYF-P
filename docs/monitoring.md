# Monitoreo y alertas de mainnet

Tarea 1.14. `scripts/monitor.mjs` corre cada hora en el worker de Railway
([`keeper-railway.md`](keeper-railway.md)) y, de respaldo, en el workflow
`Monitor` (`.github/workflows/monitor.yml`). Abre un issue con la etiqueta **`alerta`** por cada
problema. Si el problema sigue, actualiza el mismo issue en vez de abrir otro.
Cuando la revisión vuelve a pasar, lo cierra con un comentario.

**Cómo llegan los avisos:** GitHub notifica los issues nuevos a quien vigila el
repo. Cada persona de guardia activa *Watch → Custom → Issues* en SEYF-P y las
notificaciones por correo o en la app de GitHub.

Qué hacer en cada incidente, más allá de esta tabla: [`runbook.md`](runbook.md).

## Qué se revisa

| Revisión | Alerta cuando | Umbral (variable del repo) | Qué hacer |
|---|---|---|---|
| `sponsor-xlm` | El sponsor tiene poco XLM. Paga las reservas (≈1.5 XLM por usuario nuevo) y las comisiones de los usuarios | `MONITOR_SPONSOR_MIN_XLM`, 10 XLM | Enviar XLM al sponsor desde una cuenta del equipo. Sin saldo fallan las altas y los envíos patrocinados |
| `keeper-xlm` | El keeper tiene poco XLM para las comisiones de `settle` | `MONITOR_KEEPER_MIN_XLM`, 1 XLM | Enviarle XLM. La llave del keeper solo paga comisiones |
| `keeper-run` | El `/health` del worker responde 503 o no responde. Sin `MONITOR_WORKER_URL`: la última corrida exitosa del workflow Keeper es más vieja que el máximo | `MONITOR_WORKER_URL`; `MONITOR_KEEPER_MAX_HOURS`, 6 h | Ver los logs del worker en Railway o del workflow Keeper; correrlo a mano con `workflow_dispatch`; revisar el RPC |
| `contrato` | `seyf_advance` está pausado, o su tesorería está debajo del mínimo | `MONITOR_TREASURY_MIN`, 5 000 000 (0.5 USDC) | Si la pausa no fue intencional: incidente (runbook, tarea 1.15). Tesorería baja: `fund_treasury` |
| `posiciones` | Los adelantos de la lista de posiciones suman menos que `outstanding()` del contrato | — | Falta alguien en la lista: buscarlo en los eventos `advance_opened` y agregarlo a `KEEPER_EXTRA_USERS` |
| `adelanto-vencido` | Una posición sigue abierta más de la gracia después de su `expected_unlock_at` | `MONITOR_OVERDUE_GRACE_HOURS`, 48 h | El rendimiento real no cubre el adelanto: revisar el APY del vault, contactar al usuario, valorar `repay` |
| `web` | `www.seyf.app/app` no responde 200 | `MONITOR_WEB_URL` | Revisar el despliegue en Vercel |
| `api` | `/health` de Seyf-API no responde `ok: true` | `MONITOR_API_URL` (vacía = no se revisa) | Revisar el despliegue y los logs en Railway |

Si una revisión no se puede completar (RPC u Horizon caídos), también abre
alerta con el error: no saber es una alerta.

El monitor no usa llaves: solo lee Horizon, el RPC, la API de GitHub y los
endpoints públicos. Las cuentas del sponsor y del keeper salen de
`soroban/DEPLOYMENTS.md`; al rotarlas se definen `MONITOR_SPONSOR_ACCOUNT` y
`MONITOR_KEEPER_ACCOUNT`.

## Simulacro

Para comprobar que el aviso llega sin esperar un incidente: *Actions → Monitor →
Run workflow* con `simulacro` = `sponsor-xlm,keeper-xlm,keeper-run,contrato,adelanto-vencido,web,api`.
Abre un issue por alerta con el prefijo «Simulacro» y la etiqueta `simulacro`.
Las corridas normales no los cierran: se cierran a mano después de comprobar
que la notificación llegó.

## Límites conocidos

- GitHub retrasa los cron: el Keeper, programado cada 10 minutos, ha pasado casi
  8 horas sin correr (23-dic-2026), y el Monitor lo mismo. Por eso el worker de
  Railway es el principal y GitHub Actions el respaldo.
- Los avisos son issues: si GitHub cae, no llegan.
- El RPC guarda unos 7 días de eventos. El keeper y el monitor guardan la lista
  de posiciones abiertas (`scripts/lib/positions.mjs`): en un volumen de Railway
  o en el caché de Actions. Si esa lista se pierde se rehace con los eventos
  disponibles, y la revisión `posiciones` avisa si falta alguna.

## Pruebas

- 21-dic-2026, mainnet, solo lectura: primera corrida con **alerta real**, el
  sponsor `GDPVVG…` con 5.53 XLM. El resto pasó.
- 21-dic-2026, testnet, con un adelanto abierto de prueba
  ([dbc123e6…](https://stellar.expert/explorer/testnet/tx/dbc123e6b1c78027968ace9ed21a6eadcc42e31c11cdbc88658a3d04e0232388),
  repagado en [bfbbf6e7…](https://stellar.expert/explorer/testnet/tx/bfbbf6e74154e08572ad7b8c332893be348016179a4a54c2269eb732608fea29)):
  `adelanto-vencido` lo detectó, y `contrato` y `api` alertaron al forzar sus
  umbrales y una URL inválida.
