import { createClient, type SupabaseClient } from "@supabase/supabase-js";

// Cliente de Supabase con la llave secreta (solo servidor). Omite RLS, por lo que
// nunca debe exponerse al cliente. Si no hay credenciales, devolvemos null y la
// app cae a localStorage.
let cached: SupabaseClient | null = null;

/**
 * Llave secreta del servidor. `SUPABASE_SECRET_KEY` (formato `sb_secret_…`) es la
 * que crea la integración Vercel↔Supabase; `SUPABASE_SERVICE_ROLE_KEY` (JWT
 * `service_role` heredado) queda como respaldo.
 */
export function supabaseSecretKey(): string | undefined {
  return (
    process.env.SUPABASE_SECRET_KEY?.trim() ||
    process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() ||
    undefined
  );
}

export function getSupabase(): SupabaseClient | null {
  const url = process.env.SUPABASE_URL?.trim();
  const key = supabaseSecretKey();
  if (!url || !key) return null;
  if (!cached) {
    cached = createClient(url, key, {
      auth: { persistSession: false, autoRefreshToken: false },
      // Si Supabase no responde, fallar rápido: el rate-limit de /api/auth/sep10 y
      // todo /api/db/* esperaban ~7 s por consulta y la sesión tardaba en abrir.
      global: {
        fetch: (input, init) => {
          const timeout = AbortSignal.timeout(2_000);
          const signal = init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
          return fetch(input, { ...init, signal });
        },
      },
    });
    // postgrest-js reintenta los GET 3 veces (1 + 2 + 4 s) ante errores de red,
    // 503 o 520, y el TimeoutError de arriba también cuenta: eran los ~7 s.
    // supabase-js no expone la opción; el PostgrestClient la lee de `retry`.
    (cached as unknown as { rest: { retry?: boolean } }).rest.retry = false;
  }
  return cached;
}
