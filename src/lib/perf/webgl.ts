/** Decisiones de costo del 3D según el equipo. Sin three.js: se puede importar en cualquier pantalla. */

type Device = { cores?: number; memory?: number; reducedMotion?: boolean };

const matches = (query: string) =>
  typeof window !== "undefined" && !!window.matchMedia && window.matchMedia(query).matches;

/** Pantalla chica o táctil: 3D con materiales ligeros y a 30 cuadros por segundo. */
export function isMobile(): boolean {
  return matches("(max-width: 880px), (pointer: coarse)");
}

/**
 * Imagen fija en vez de 3D: movimiento reducido o gama baja (4 GB o 4 núcleos).
 * Safari no publica la memoria y redondea los núcleos hacia abajo, así que ahí
 * los núcleos solos no bastan para llamarlo gama baja.
 */
export function needsStatic3D({ cores, memory, reducedMotion }: Device): boolean {
  if (reducedMotion) return true;
  if (memory === undefined) return cores !== undefined && cores <= 2;
  return memory <= 4 || (cores !== undefined && cores <= 4);
}

export function shouldUseStatic3D(): boolean {
  if (typeof navigator === "undefined") return true;
  const nav = navigator as Navigator & { deviceMemory?: number };
  return needsStatic3D({
    cores: nav.hardwareConcurrency,
    memory: nav.deviceMemory,
    reducedMotion: matches("(prefers-reduced-motion: reduce)"),
  });
}

/** Píxeles por punto: hasta 1.25 en móvil y 2 en escritorio. */
export function getOptimalPixelRatio(mobile: boolean, dpr: number): number {
  return Math.min(dpr || 1, mobile ? 1.25 : 2);
}

/**
 * Limita la frecuencia de dibujo. Devuelve los segundos desde el último cuadro
 * dibujado, o `null` si todavía no toca. `reset` evita un salto tras una pausa.
 */
export function createFrameGate(fps: number | null) {
  const interval = fps ? 1000 / fps : 0;
  let last: number | null = null;
  return {
    next(now: number): number | null {
      if (last === null) {
        last = now;
        return 0;
      }
      const elapsed = now - last;
      // 1 ms de tolerancia: requestAnimationFrame no cae exacto en el intervalo
      if (elapsed < interval - 1) return null;
      last = now;
      return Math.min(elapsed / 1000, 0.05);
    },
    reset() {
      last = null;
    },
  };
}
