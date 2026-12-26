/** ¿3D o imagen fija? Sin three.js: se puede importar en cualquier pantalla. */

type Device = { mobile?: boolean; cores?: number; memory?: number; reducedMotion?: boolean };

/** La misma condición que usa el bloque "móvil ligero" de landing.css. */
export const MOBILE_QUERY = "(max-width: 880px), (pointer: coarse)";

const matches = (query: string) =>
  typeof window !== "undefined" && !!window.matchMedia && window.matchMedia(query).matches;

/**
 * Imagen fija en móvil, con movimiento reducido o en computadoras modestas (4 GB
 * o 4 núcleos). En un teléfono, preparar el 3D detiene el desplazamiento.
 * Safari no publica la memoria y redondea los núcleos hacia abajo, así que ahí
 * 4 núcleos no bastan para llamarlo modesto.
 */
export function needsStatic3D({ mobile, cores, memory, reducedMotion }: Device): boolean {
  if (mobile || reducedMotion) return true;
  if (memory === undefined) return cores !== undefined && cores <= 2;
  return memory <= 4 || (cores !== undefined && cores <= 4);
}

export function shouldUseStatic3D(): boolean {
  if (typeof navigator === "undefined") return true;
  const nav = navigator as Navigator & { deviceMemory?: number };
  return needsStatic3D({
    mobile: matches(MOBILE_QUERY),
    cores: nav.hardwareConcurrency,
    memory: nav.deviceMemory,
    reducedMotion: matches("(prefers-reduced-motion: reduce)"),
  });
}
