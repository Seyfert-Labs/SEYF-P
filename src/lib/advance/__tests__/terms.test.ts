import { describe, expect, it } from 'vitest'
import { estimateClose, sharesWithinCap, supportsShareClose, withSlippageUp } from '../terms'

describe('condiciones del adelanto', () => {
  it('reconoce la versión del contrato por sus parámetros', () => {
    expect(supportsShareClose({})).toBe(false)
    expect(supportsShareClose({ expiry_grace_days: 0 })).toBe(true)
  })

  it('suma la tolerancia hacia arriba, también en montos mínimos', () => {
    expect(withSlippageUp(10_000n)).toBe(10_050n)
    expect(withSlippageUp(1n)).toBe(2n)
  })

  it('estima lo mismo que cobró el contrato en testnet', () => {
    // close_with_shares del 23-dic-2026: 9 860 de 1 499 501 acciones.
    const e = estimateClose({ shares: 1_499_501n, advance: 9_859n, valueNow: 1_499_499n, maxRecoveryBps: 500 })!
    expect(e.sharesKept).toBe(9_860n)
    expect(e.maxSharesKept).toBe(9_910n)
    expect(e.allowed).toBe(true)
  })

  it('no permite cerrar si pasa del tope fijado al abrir', () => {
    const e = estimateClose({ shares: 1_000n, advance: 50n, valueNow: 900n, maxRecoveryBps: 500 })!
    expect(e.sharesKept).toBe(56n)
    expect(e.allowed).toBe(false)
    expect(estimateClose({ shares: 1_000n, advance: 50n, valueNow: 0n, maxRecoveryBps: 500 })).toBeNull()
  })

  it('el máximo firmado nunca pasa del tope', () => {
    const e = estimateClose({ shares: 10_000n, advance: 499n, valueNow: 10_000n, maxRecoveryBps: 500 })!
    expect(e.maxSharesKept).toBe(500n)
  })

  it('aparta solo lo que cabe en el tope por persona', () => {
    expect(sharesWithinCap(1_000n, 1_100n, null)).toBe(1_000n)
    expect(sharesWithinCap(1_000n, 1_100n, 5_000n)).toBe(1_000n)
    const shares = sharesWithinCap(200_0000000n, 220_0000000n, 100_0000000n)
    expect((shares * 220n) / 200n).toBeLessThan(100_0000000n)
    expect((shares * 220n) / 200n).toBeGreaterThan(99_8000000n)
  })
})
