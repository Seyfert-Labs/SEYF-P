/**
 * Condiciones del adelanto que dependen de la versión de `seyf_advance`. La
 * versión se reconoce por sus parámetros: la de diciembre trae
 * `expiry_grace_days`; la de octubre no. Así la app sigue al contrato que esté
 * configurado, sin banderas. Funciones puras, para servidor y cliente.
 */

import { SLIPPAGE_BPS } from '@/lib/advance/config'

const BPS = 10_000n

const ceilDiv = (a: bigint, b: bigint) => (a + b - 1n) / b

/** `amount` más la tolerancia, redondeado hacia arriba. */
export function withSlippageUp(amount: bigint): bigint {
  return ceilDiv(amount * (BPS + SLIPPAGE_BPS), BPS)
}

/** El contrato admite cierre con acciones, vencimiento y los argumentos nuevos de `open_advance`. */
export function supportsShareClose(params: { expiry_grace_days?: number }): boolean {
  return params.expiry_grace_days !== undefined
}

export type CloseEstimate = {
  /** Acciones que tomaría hoy la tesorería: techo(A × acciones / V_now). */
  sharesKept: bigint
  /** Lo que se firma como máximo: lo estimado más la tolerancia, sin pasar del tope. */
  maxSharesKept: bigint
  /** `false` si supera el tope fijado al abrir: solo queda repagar o esperar. */
  allowed: boolean
}

/** Misma cuenta que `recover_with_shares` en el contrato. `null` si el vault reporta valor cero. */
export function estimateClose(p: {
  shares: bigint
  advance: bigint
  valueNow: bigint
  maxRecoveryBps: number
}): CloseEstimate | null {
  if (p.valueNow <= 0n) return null
  const sharesKept = ceilDiv(p.advance * p.shares, p.valueNow)
  const cap = (p.shares * BigInt(p.maxRecoveryBps)) / BPS
  const withMargin = withSlippageUp(sharesKept)
  return {
    sharesKept,
    maxSharesKept: withMargin < cap ? withMargin : cap,
    allowed: sharesKept <= cap,
  }
}

/**
 * Acciones que se pueden bloquear sin pasar del valor máximo por usuario. Deja
 * 0.1 % de margen porque la acción sube de valor entre la cotización y la firma.
 */
export function sharesWithinCap(shares: bigint, value: bigint, maxLockedValue: bigint | null): bigint {
  if (maxLockedValue === null || value <= 0n || value * 1_001n <= maxLockedValue * 1_000n) return shares
  return (shares * maxLockedValue * 999n) / (value * 1_000n)
}
