# Keeper y monitor en Railway

`scripts/worker.mjs` corre el keeper cada 10 minutos y el monitor cada hora en un
solo proceso. Los workflows de GitHub Actions siguen activos como respaldo: si los
dos intentan cerrar la misma posición, el segundo lo nota y no lo cuenta como falla.

Estado: preparado, sin desplegar. Documentación de Railway consultada el 23-dic-2026.

## 1. Cuenta del keeper

Railway usa una cuenta **nueva**, distinta de la de GitHub Actions, para que los
dos no choquen por el número de secuencia. Solo paga comisiones: con 5 XLM basta.

```bash
stellar keys generate seyf-keeper-railway --network mainnet
stellar keys address seyf-keeper-railway          # enviar aquí 5 XLM
stellar keys secret seyf-keeper-railway | pbcopy  # pegar en Railway, no en un chat
```

Anota la dirección en `soroban/DEPLOYMENTS.md`.

## 2. Token de GitHub (para abrir los issues de alerta)

GitHub → *Settings → Developer settings → Fine-grained tokens*: solo el repositorio
`SEYF-P`, permiso **Issues: Read and write** y con fecha de vencimiento. Ninguno más.

## 3. Servicio

En el proyecto de Railway, un servicio nuevo desde el repo `SEYF-P`, rama `meridian`:

| Ajuste | Valor |
| --- | --- |
| Build command | `true` (no hace falta compilar la web) |
| Start command | `node scripts/worker.mjs` |
| Healthcheck path | `/live` |
| Restart policy | `Always` (en plan gratuito, `On Failure`) |
| Volumen | montado en `/data` |
| Réplicas | 1 |

`/live` solo dice que el proceso vive. No uses `/health` como healthcheck: Railway
lo sigue revisando después del despliegue y reiniciaría el worker cada vez que
falle el RPC.

| Variable | Valor |
| --- | --- |
| `KEEPER_SECRET` | la llave del paso 1 (*sealed*) |
| `GITHUB_TOKEN` | el token del paso 2 (*sealed*) |
| `GITHUB_REPOSITORY` | `Seyfert-Labs/SEYF-P` |
| `MONITOR_REPORT` | `1` |
| `NEXT_PUBLIC_STELLAR_NETWORK` | `mainnet` |
| `NEXT_PUBLIC_STELLAR_ADVANCE_CONTRACT` | el contrato vigente de `soroban/DEPLOYMENTS.md` |
| `MONITOR_SPONSOR_ACCOUNT` | la cuenta del sponsor de `soroban/DEPLOYMENTS.md` |
| `MONITOR_KEEPER_ACCOUNT` | la dirección del paso 1 |
| `RAILPACK_NODE_VERSION` | `22` |
| `SOROBAN_RPC_URL`, `MONITOR_API_URL` | opcionales |

Para la primera prueba agrega `KEEPER_DRY_RUN=1`: simula sin enviar. Después se quita.

## 4. Comprobar

1. Genera el dominio público del servicio y abre `/health`: debe responder 200 con
   `"ok":true` y la hora de la última corrida de cada tarea.
2. En el repo, define la variable `MONITOR_WORKER_URL` con ese dominio. Desde ahí, el
   monitor de GitHub vigila al worker.

`/health` da 503 si el keeper lleva más de 35 minutos sin terminar bien.
