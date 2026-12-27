"use client";

/* Ahorro que quedó en el vault anterior: solo se puede retirar. No aparece si la
   cuenta no tiene saldo ahí o si no hay vault anterior configurado. */
import { useEffect, useState } from "react";
import { getPreviousVaultPosition, withdrawPreviousVault } from "@/components/retiro/api";
import { formatUnits } from "@/components/retiro/units";
import { useAppRetiro } from "./RetiroContext";

/** Dos decimales hacia abajo; completo si es menos de un centavo. */
function usdc(units: bigint): string {
  const cent = BigInt(100_000);
  return formatUnits(units >= cent ? (units / cent) * cent : units);
}

export function AhorroAnteriorCard({ hide, onDone }: { hide: boolean; onDone: () => void }) {
  const app = useAppRetiro();
  const publicKey = app?.ctx.publicKey ?? null;
  const [value, setValue] = useState<bigint | null>(null);
  const [state, setState] = useState<"idle" | "busy" | "done">("idle");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!publicKey) return;
    let alive = true;
    getPreviousVaultPosition(publicKey)
      .then((p) => alive && setValue(p ? BigInt(p.value) : null))
      // Sin lectura no se muestra nada: el resto de Inicio no depende de esto.
      .catch((e) => console.warn("[ahorro anterior]", e instanceof Error ? e.message : e));
    return () => {
      alive = false;
    };
  }, [publicKey]);

  if (!app || !publicKey || !value || value <= BigInt(0)) return null;
  const sessionOk = app.sep10.state === "ok";
  const busy = state === "busy";

  const withdraw = async () => {
    setState("busy");
    setError(null);
    try {
      await withdrawPreviousVault(app.ctx.getClient(), publicKey);
      setState("done");
      // La red tarda unos segundos en reflejar el saldo.
      setTimeout(onDone, 5_000);
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudo retirar. Intenta de nuevo.");
      setState("idle");
    }
  };

  return (
    <section className="card rise" style={{ marginTop: 14 }} aria-live="polite">
      <p className="eyebrow">Tu ahorro anterior</p>
      {state !== "done" && (
        <p className="num" style={{ margin: "8px 0 0", fontSize: 26, fontWeight: 800, lineHeight: 1.1 }}>
          {hide ? "••••••" : `${usdc(value)} USDC`}
        </p>
      )}
      {state === "done" ? (
        <p style={{ margin: "10px 0 0", fontSize: 13, color: "var(--txt-muted)", lineHeight: 1.45 }}>
          Listo, retiraste tu ahorro. En unos segundos lo verás en tu saldo disponible.
        </p>
      ) : (
        <>
          <p style={{ margin: "8px 0 0", fontSize: 13, color: "var(--txt-muted)", lineHeight: 1.45 }}>
            Cambiamos de bóveda. Este dinero sigue siendo tuyo: retíralo a tu saldo y, si quieres, vuelve a
            ahorrarlo en la nueva. No pagas comisión.
          </p>
          <button
            type="button"
            className="btn btn-primary"
            style={{ marginTop: 14, width: "100%" }}
            onClick={() => void withdraw()}
            disabled={busy || !sessionOk}
          >
            {busy ? <><span className="spin" /> Retirando…</> : "Retirar todo"}
          </button>
          {error && (
            <p role="alert" style={{ margin: "10px 0 0", fontSize: 13, color: "var(--down, #ff8a8a)", lineHeight: 1.45 }}>
              {error}
            </p>
          )}
        </>
      )}
    </section>
  );
}
