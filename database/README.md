# SEYF — Base de datos (Supabase)

> Supabase guarda metadatos y los contadores del rate limit. Los saldos, el
> vault y el adelanto se leen de Stellar. No se usa Redis/Upstash: toda la
> persistencia del servidor vive aquí.

## Qué desplegar

**Un solo archivo: [`schema.sql`](./schema.sql).** Trae las 8 tablas, los
índices, la función del rate limit, RLS, los permisos y una limpieza horaria
opcional con `pg_cron`. Es **idempotente**: se puede correr varias veces y no
borra datos. No hay migraciones sueltas.

### Pasos (proyecto nuevo)

1. Crea el proyecto en Supabase (región cercana a Vercel `iad1`: `us-east-1`).
2. SQL Editor → pega **todo** `schema.sql` → Run.
3. La consulta final debe listar las 8 tablas, cada una con `rls = true`.
4. Apunta la app al proyecto con estas variables (solo servidor), en Vercel
   (Production y Preview) y en `.env.local`, y vuelve a desplegar:

```env
NEXT_PUBLIC_USE_SUPABASE=true
SUPABASE_URL=https://<ref>.supabase.co
SUPABASE_SECRET_KEY=<llave secreta sb_secret_…>   # NUNCA en el cliente ni bajo NEXT_PUBLIC_
```

Si el despliegue aún usa la llave heredada `service_role`, el código la lee de
`SUPABASE_SERVICE_ROLE_KEY` cuando falta `SUPABASE_SECRET_KEY`.

> RLS está activo en todas las tablas y no hay políticas: solo `service_role`
> (el servidor) entra. `anon` y `authenticated` no tienen permisos, ni sobre
> estas tablas ni, por defecto, sobre las tablas y secuencias que se creen
> después en `public`. Una tabla nueva igual tiene que activar RLS y entrar al
> bloque de seguridad de `schema.sql`. Las funciones nuevas siguen siendo
> ejecutables por `PUBLIC` (regla global de Postgres): cada una necesita su
> propio `revoke`, como `bump_rate_limit`.

## Inventario — 8 tablas

Cada tabla y columna la lee o escribe `src/lib/supabase/db.ts`.

| Tabla | Guarda | Llave | Usada por |
|---|---|---|---|
| `profiles` | Perfil: cuenta Stellar, email y perfil de riesgo | `wallet_address` | `/api/db/profile` · `lib/store.ts` |
| `vaults` | Bóvedas de ahorro: nombre, meta, plan/estrategia, último saldo leído on-chain y ancla del **money timer** | `(wallet_address, id)` | `/api/db/vaults` · `lib/store.ts` |
| `bonus_claims` | Bono de bienvenida reclamado (monto, tx) | `wallet_address` | `/api/db/bonus` · `store.setBonus` |
| `kyc_state` | Estado del KYC de Etherfuse (status, aprobación, rechazo) | `(customer_id, wallet_public_key)` | `lib/seyf/kyc-state-store` · `/api/seyf/kyc/status` |
| `onboarding_sessions` | Cuenta Stellar → `{customerId, bankAccountId}` de Etherfuse | `wallet_public_key` | `lib/seyf/onboarding-session-store` |
| `kyc_agreements` | Aceptación de términos de Etherfuse | `(customer_id, wallet_public_key)` | `lib/seyf/agreements-state-store` |
| `rate_limit_buckets` | Contadores del rate limit (hits, expira) | `bucket_key` | `lib/seyf/guards` |
| `onramp_locks` | Lock para evitar órdenes de onramp simultáneas | `customer_id` | `/api/seyf/etherfuse/order/onramp` |

`profiles`, `vaults` y `bonus_claims` usan `wallet_address` como llave del
usuario; `vaults` y `bonus_claims` tienen FK a `profiles` con `on delete cascade`.
El id de una bóveda lo genera el cliente (`v_<timestamp>`), por eso la llave de
`vaults` incluye la wallet: un usuario no puede reescribir la bóveda de otro.

### Qué salió en diciembre de 2026

El esquema anterior tenía 14 tablas. Salieron seis sin lectores en el código
(`deposit_clabes`, `bank_accounts`, `transactions`, `conversions`,
`monthly_limits`, `advance_sessions`), dos columnas heredadas de `profiles`
(`privy_did`, `embedded_wallet_address`) y tres índices que ninguna consulta
necesitaba: `profiles(email)`, `vaults(wallet_address)` (lo cubre la llave nueva)
y `kyc_state(wallet_public_key)` (las lecturas filtran por la llave completa).
Después salieron `profiles.full_name` y `profiles.phone`: nada en el código los
escribía. La versión anterior sigue en el historial de Git.

## Contador del rate limit

`bump_rate_limit(p_key, p_window_sec)` suma un intento en una sola sentencia y
devuelve `hits` y `expires_at`. La llama `bumpRateLimitBucket` en
`src/lib/supabase/db.ts`; solo `service_role` puede ejecutarla.

- **Si la función no existe**, el servidor lee y luego escribe, y con
  solicitudes simultáneas puede perder intentos.
- **Si el contador falla** (sin Supabase, sin tabla o sin permisos), la solicitud
  pasa y el error queda en los registros con el prefijo `[rate-limit]`, sin la IP.
- **Limpieza:** si `pg_cron` está disponible, la tarea `seyf-limpiar-vencidos`
  borra cada hora los contadores y locks vencidos hace más de una hora. Sin
  `pg_cron` el esquema se aplica igual; las filas vencidas no cambian el
  resultado, solo ocupan espacio.

Para repetir la prueba de concurrencia en un Postgres desechable (nunca en producción):

```bash
psql "$URL" -c "create role anon; create role authenticated; create role service_role;"
psql "$URL" -f database/schema.sql
pgbench -n -c 20 -j 4 -t 50 -f database/tests/rate-limit-bump.sql "$URL"
psql "$URL" -c "select hits from public.rate_limit_buckets where bucket_key = 'pgbench'"   # 1000

# Comparación con el método anterior, leer y luego escribir:
psql "$URL" -c "insert into public.rate_limit_buckets values ('pgbench-anterior', 0, now() + interval '1 hour')"
pgbench -n -c 20 -j 4 -t 50 -f database/tests/rate-limit-leer-escribir.sql "$URL"
psql "$URL" -c "select hits from public.rate_limit_buckets where bucket_key = 'pgbench-anterior'" # menos de 1000
```

## Money timer (saldo que crece en pantalla)

La UI **no** escribe el saldo cada segundo. Guarda `vaults.balance` (saldo real) y
`vaults.updated_at` (ancla temporal); la pantalla deriva:

```
valor = balance + balance × (APY/100) × (ahora − updated_at)
```

Tras cada abono/retiro la app actualiza `balance` y `updated_at`.

> Las credenciales de la base (URL, llaves) **no** están en el repo: viven en
> las variables de Vercel y en `.env.local` (no versionado).
