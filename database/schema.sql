-- =============================================================================
-- SEYF — esquema de Supabase (Postgres)
-- =============================================================================
--
-- CÓMO DESPLEGARLO EN UN PROYECTO NUEVO
--   1. supabase.com → New project (región cercana a Vercel iad1: us-east-1).
--   2. SQL Editor → New query → pegar TODO este archivo → Run.
--      Es idempotente: se puede correr varias veces y no borra datos.
--   3. Revisar la comprobación final (sección E): 8 tablas, todas con rls = true.
--   4. En Vercel (Production y Preview) y en .env.local:
--        SUPABASE_URL=https://<ref>.supabase.co
--        SUPABASE_SERVICE_ROLE_KEY=<llave secreta>   (solo servidor, nunca NEXT_PUBLIC_)
--        NEXT_PUBLIC_USE_SUPABASE=true
--      y volver a desplegar (las variables se leen en build/arranque).
--
-- QUÉ GUARDA
--   Solo metadatos: perfil, nombres de bóvedas, estado de KYC de Etherfuse,
--   el bono reclamado, los contadores del rate limit y un lock del onramp.
--   Saldos, vault y adelanto se leen de Stellar. Cada tabla y columna de aquí
--   la lee o escribe src/lib/supabase/db.ts; nada más.
--
--   `wallet_address` / `wallet_public_key` es la cuenta Stellar de la sesión
--   SEP-10: /api/db/* exige wallet === sub de la sesión (src/lib/stellar/db-auth.ts).
--
-- ESQUEMA ANTERIOR
--   Hasta diciembre de 2026 el esquema traía 14 tablas, seis de ellas del riel
--   EVM o sin lectores (deposit_clabes, bank_accounts, transactions,
--   conversions, monthly_limits, advance_sessions) y dos columnas heredadas de
--   profiles (embedded_wallet_address, privy_did). Después salieron
--   profiles.full_name y profiles.phone, que nada escribía. Este archivo ya no
--   las crea ni las borra. La versión anterior sigue en el historial de Git.
--
-- MONEY TIMER
--   No se guarda el saldo cada segundo: vaults.balance + vaults.updated_at son
--   el ancla y la UI calcula balance × APY × (ahora − updated_at).
-- =============================================================================


-- ─────────────────────────────────────────────────────────────────────────────
-- A) PERFIL, BÓVEDAS Y BONO
-- ─────────────────────────────────────────────────────────────────────────────

create table if not exists public.profiles (
  wallet_address text primary key,                    -- cuenta Stellar de la sesión
  email          text,
  risk_profile   text,                                -- conservador | moderado | balanceado
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);

-- Bóvedas: metadata (nombre, meta) + ancla del money timer. El saldo real es on-chain.
-- El cliente genera el id (v_<timestamp>), así que la llave incluye la wallet: un
-- usuario no puede reescribir la bóveda de otro aunque adivine su id.
create table if not exists public.vaults (
  wallet_address text not null references public.profiles(wallet_address) on delete cascade,
  id             text not null,
  name           text not null,
  goal           numeric not null default 0,
  balance        numeric not null default 0,
  apy            numeric not null default 0,
  color          text,
  plan_id        text,                                -- conservador | moderado | balanceado
  strategy_id    text,                                -- cetes | usdc | xlm
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  primary key (wallet_address, id)
);

comment on column public.vaults.balance    is 'Último saldo leído on-chain. Se reescribe al abonar/retirar y al sincronizar.';
comment on column public.vaults.updated_at is 'Ancla del money timer: la UI deriva el crecimiento desde aquí.';

create table if not exists public.bonus_claims (
  wallet_address text primary key references public.profiles(wallet_address) on delete cascade,
  amount         numeric not null,
  tx_id          text,
  claimed_at     timestamptz not null default now()
);


-- ─────────────────────────────────────────────────────────────────────────────
-- B) KYC Y ONBOARDING (Etherfuse; hoy solo en testnet)
-- ─────────────────────────────────────────────────────────────────────────────

create table if not exists public.kyc_state (
  customer_id              text not null,
  wallet_public_key        text not null,
  status                   text not null,
  approved_at              timestamptz,
  current_rejection_reason text,
  last_event_id            text,
  updated_at               timestamptz not null default now(),
  primary key (customer_id, wallet_public_key)
);

-- customer_id y bank_account_id son permanentes por usuario: no regenerar por sesión.
create table if not exists public.onboarding_sessions (
  wallet_public_key text primary key,
  customer_id       text not null,
  bank_account_id   text not null,
  updated_at        timestamptz not null default now()
);

create table if not exists public.kyc_agreements (
  customer_id       text not null,
  wallet_public_key text not null,
  accepted          boolean not null default false,
  accepted_at       timestamptz,
  updated_at        timestamptz not null default now(),
  primary key (customer_id, wallet_public_key)
);


-- ─────────────────────────────────────────────────────────────────────────────
-- C) RATE LIMIT Y LOCK DEL ONRAMP
-- ─────────────────────────────────────────────────────────────────────────────

-- Lo usan el sponsor y /api/auth/sep10 (src/lib/seyf/guards.ts).
create table if not exists public.rate_limit_buckets (
  bucket_key text primary key,
  hits       int not null default 0,
  expires_at timestamptz not null
);
create index if not exists rate_limit_buckets_expires_idx on public.rate_limit_buckets(expires_at);

-- Suma un intento al contador en una sola sentencia. Dos solicitudes simultáneas
-- cuentan dos: leer y luego escribir desde el servidor podía perder una.
-- Si la ventana ya venció, el contador vuelve a 1 con una ventana nueva.
-- La llama bumpRateLimitBucket (src/lib/supabase/db.ts) con service_role.
create or replace function public.bump_rate_limit(p_key text, p_window_sec int)
returns table (hits int, expires_at timestamptz)
language sql
set search_path = ''
as $$
  insert into public.rate_limit_buckets as b (bucket_key, hits, expires_at)
  values (p_key, 1, now() + make_interval(secs => p_window_sec))
  on conflict (bucket_key) do update
    set hits       = case when b.expires_at <= now() then 1 else b.hits + 1 end,
        expires_at = case when b.expires_at <= now() then excluded.expires_at else b.expires_at end
  returning b.hits, b.expires_at;
$$;

create table if not exists public.onramp_locks (
  customer_id text primary key,
  expires_at  timestamptz not null
);
create index if not exists onramp_locks_expires_idx on public.onramp_locks(expires_at);

-- Limpieza de contadores y locks vencidos, cada hora con pg_cron. Las filas
-- vencidas no afectan el resultado (bump_rate_limit reinicia la ventana), solo
-- ocupan espacio. Si pg_cron no está disponible, el script sigue sin la tarea.
do $$
begin
  create extension if not exists pg_cron with schema pg_catalog;
  perform cron.schedule(
    'seyf-limpiar-vencidos',
    '17 * * * *',
    $job$
      delete from public.rate_limit_buckets where expires_at < now() - interval '1 hour';
      delete from public.onramp_locks where expires_at < now() - interval '1 hour';
    $job$
  );
exception when others then
  raise notice 'pg_cron no disponible; sin limpieza automática: %', sqlerrm;
end $$;


-- ─────────────────────────────────────────────────────────────────────────────
-- D) SEGURIDAD — solo el servidor (service_role) entra
-- ─────────────────────────────────────────────────────────────────────────────
-- RLS activo y SIN políticas: anon/authenticated no leen ni escriben nada por la
-- Data API; service_role omite RLS. Además se retiran los grants por si acaso y se
-- dan a service_role de forma explícita, sin depender de los privilegios por
-- defecto del proyecto.

do $$
declare t text;
begin
  foreach t in array array[
    'profiles','vaults','bonus_claims','kyc_state','onboarding_sessions',
    'kyc_agreements','rate_limit_buckets','onramp_locks'
  ] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from anon, authenticated', t);
    execute format('grant select, insert, update, delete on table public.%I to service_role', t);
  end loop;
end $$;

-- Las funciones de public son ejecutables por cualquiera salvo que se revoque.
revoke all on function public.bump_rate_limit(text, int) from public, anon, authenticated;
grant execute on function public.bump_rate_limit(text, int) to service_role;

-- Lo que se cree después en public tampoco queda abierto. Supabase da por defecto
-- permisos a anon y authenticated sobre cada tabla, secuencia y función nueva;
-- se quitan para los objetos que cree el rol que corre este script (postgres en
-- el SQL Editor). service_role conserva los suyos. Una tabla nueva igual debe
-- activar RLS y agregarse al bloque de arriba.
-- Ojo con las funciones: Postgres da EXECUTE a PUBLIC en toda función nueva y eso
-- no se quita por esquema. Cada función nueva hace su propio revoke, como
-- bump_rate_limit arriba (sobre todo si es security definer).
alter default privileges in schema public revoke all on tables from anon, authenticated;
alter default privileges in schema public revoke all on sequences from anon, authenticated;
alter default privileges in schema public revoke all on functions from anon, authenticated;


-- ─────────────────────────────────────────────────────────────────────────────
-- E) COMPROBACIÓN — deben salir las 8 tablas con rls = true
-- ─────────────────────────────────────────────────────────────────────────────

select c.relname as tabla, c.relrowsecurity as rls
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relkind = 'r'
  and c.relname in (
    'profiles','vaults','bonus_claims','kyc_state','onboarding_sessions',
    'kyc_agreements','rate_limit_buckets','onramp_locks'
  )
order by c.relname;
