import 'server-only'

/**
 * Lecturas y XDR del contrato `seyf_advance` (soroban/seyf_advance).
 * El contrato bloquea acciones del vault, paga el adelanto desde su tesorería y
 * las libera con `repay`, con `settle` cuando el rendimiento cubre el adelanto o,
 * en la versión de diciembre, con `close_with_shares`. Sirve a las dos versiones
 * (ver `terms.ts`).
 */

import { Address, nativeToScVal } from '@stellar/stellar-sdk'
import { advanceContractId, withSlippage } from '@/lib/advance/config'
import { AdvanceError, buildInvokeXdr, readContract, type ContractErrorMessages } from '@/lib/advance/soroban'
import { estimateClose, supportsShareClose, withSlippageUp } from '@/lib/advance/terms'

/** `seyf_advance::Error`, con el código de `error.rs`. */
const ADVANCE_ERRORS: Record<number, string> = {
  1: 'Los adelantos están en pausa.',
  2: 'Tu cuenta aún no está habilitada para adelantos.',
  3: 'Ya tienes un adelanto activo.',
  4: 'No tienes un adelanto activo.',
  5: 'El rendimiento todavía no cubre el adelanto.',
  6: 'El plazo está fuera del rango permitido.',
  7: 'Indica cuántas acciones quieres bloquear.',
  8: 'El adelanto supera el máximo sobre el valor de tu ahorro.',
  9: 'El adelanto supera el tope por usuario.',
  10: 'Se alcanzó el tope total de adelantos.',
  11: 'La tesorería no tiene fondos suficientes para este adelanto.',
  12: 'El adelanto quedó por debajo del mínimo aceptado.',
  14: 'Monto inválido.',
  16: 'El vault reportó un valor inválido.',
  17: 'El monto es demasiado grande.',
  18: 'El adelanto quedó por encima del máximo aceptado.',
  19: 'Tu ahorro supera el máximo que se puede apartar por persona.',
  20: 'Las condiciones del adelanto cambiaron. Vuelve a cotizar.',
  21: 'El adelanto todavía no vence.',
  22: 'Hoy no se puede pagar el adelanto con tu ahorro. Puedes repagarlo en USDC.',
}

const advanceErrors: ContractErrorMessages = (code, contractId) =>
  contractId === advanceContractId() || contractId === '' ? ADVANCE_ERRORS[code] : undefined

const i128 = (n: bigint) => nativeToScVal(n, { type: 'i128' })
const u32 = (n: number) => nativeToScVal(n, { type: 'u32' })
const addr = (a: string) => new Address(a).toScVal()

type RawPosition = {
  shares: bigint
  value_at_open: bigint
  advance: bigint
  opened_at: bigint
  expected_unlock_at: bigint
  // Versión de diciembre
  expires_at?: bigint
  max_recovery_bps?: number
}

type RawParams = {
  apy_bps: number
  max_advance_bps: number
  min_term_days: number
  max_term_days: number
  per_user_cap: bigint
  global_cap: bigint
  allowlist_on: boolean
  // Versión de diciembre
  max_locked_value?: bigint
  expiry_grace_days?: number
}

/** Montos en strings de unidades mínimas; fechas en segundos Unix. */
export type AdvancePosition = {
  shares: string
  valueAtOpen: string
  advance: string
  openedAt: number
  expectedUnlockAt: number
  /** Desde cuándo se puede cerrar pagando con acciones sin la firma del usuario; `null` = nunca. */
  expiresAt: number | null
}

export type AdvanceParams = {
  apyBps: number
  maxAdvanceBps: number
  minTermDays: number
  maxTermDays: number
  perUserCap: string
  globalCap: string
  allowlistOn: boolean
  /** Valor máximo que un usuario puede bloquear; `null` si el contrato no lo limita. */
  maxLockedValue: string | null
  /** Días tras el plazo para que venza un adelanto nuevo; 0 = no vence. */
  expiryGraceDays: number
}

/** Cerrar hoy pagando con acciones; `null` si no hay adelanto o el contrato no lo admite. */
export type ShareClose = { sharesKept: string; maxSharesKept: string; allowed: boolean }

export type UnlockStatus = { valueNow: string; unlockValue: string; covered: boolean }

export async function quoteAdvance(
  caller: string,
  shares: bigint,
  termDays: number,
): Promise<{ value: string; advance: string }> {
  const [value, advance] = await readContract<[bigint, bigint]>(
    caller,
    advanceContractId(),
    'quote',
    [i128(shares), u32(termDays)],
    advanceErrors,
  )
  return { value: value.toString(), advance: advance.toString() }
}

export async function advancePosition(address: string): Promise<{
  position: AdvancePosition | null
  unlockStatus: UnlockStatus
  shareClose: ShareClose | null
  params: AdvanceParams
  treasury: string
}> {
  const contract = advanceContractId()
  const [raw, params, treasury] = await Promise.all([
    readContract<RawPosition | null>(address, contract, 'position', [addr(address)], advanceErrors),
    readContract<RawParams>(address, contract, 'params', [], advanceErrors),
    readContract<bigint>(address, contract, 'treasury', [], advanceErrors),
  ])

  let unlockStatus: UnlockStatus = { valueNow: '0', unlockValue: '0', covered: false }
  let shareClose: ShareClose | null = null
  if (raw) {
    const [valueNow, unlockValue] = await readContract<[bigint, bigint]>(
      address,
      contract,
      'unlock_status',
      [addr(address)],
      advanceErrors,
    )
    unlockStatus = {
      valueNow: valueNow.toString(),
      unlockValue: unlockValue.toString(),
      covered: valueNow >= unlockValue,
    }
    const estimate = supportsShareClose(params)
      ? estimateClose({ shares: raw.shares, advance: raw.advance, valueNow, maxRecoveryBps: raw.max_recovery_bps ?? 0 })
      : null
    if (estimate) {
      shareClose = {
        sharesKept: estimate.sharesKept.toString(),
        maxSharesKept: estimate.maxSharesKept.toString(),
        allowed: estimate.allowed,
      }
    }
  }

  return {
    position: raw
      ? {
          shares: raw.shares.toString(),
          valueAtOpen: raw.value_at_open.toString(),
          advance: raw.advance.toString(),
          openedAt: Number(raw.opened_at),
          expectedUnlockAt: Number(raw.expected_unlock_at),
          expiresAt: raw.expires_at ? Number(raw.expires_at) : null,
        }
      : null,
    unlockStatus,
    shareClose,
    params: {
      apyBps: params.apy_bps,
      maxAdvanceBps: params.max_advance_bps,
      minTermDays: params.min_term_days,
      maxTermDays: params.max_term_days,
      perUserCap: params.per_user_cap.toString(),
      globalCap: params.global_cap.toString(),
      allowlistOn: params.allowlist_on,
      maxLockedValue: params.max_locked_value?.toString() ?? null,
      expiryGraceDays: params.expiry_grace_days ?? 0,
    },
    treasury: treasury.toString(),
  }
}

export type OpenTerms = {
  /** Por defecto, la cotización menos 0.5 %. */
  minAdvance?: bigint
  /** Por defecto, la cotización más 0.5 %. Solo en la versión de diciembre. */
  maxAdvance?: bigint
  /** Días de gracia que vio el usuario. Obligatorio si el contrato tiene vencimiento. */
  graceDays?: number
}

/**
 * `open_advance` con los argumentos de la versión configurada:
 *   octubre:   (user, shares, term_days, min_advance)
 *   diciembre: (user, shares, term_days, min_advance, max_advance, grace_days)
 */
export async function buildOpenAdvance(
  address: string,
  shares: bigint,
  termDays: number,
  terms: OpenTerms = {},
): Promise<string> {
  const contract = advanceContractId()
  const params = await readContract<RawParams>(address, contract, 'params', [], advanceErrors)
  const current = supportsShareClose(params)

  // El usuario acepta el vencimiento al firmar: no se rellena sin que lo haya visto.
  if (current && params.expiry_grace_days !== 0 && terms.graceDays === undefined) {
    throw new AdvanceError(422, 'Este adelanto tiene vencimiento. Actualiza la app para ver las condiciones.')
  }

  let min = terms.minAdvance
  let max = terms.maxAdvance
  if (min === undefined || (current && max === undefined)) {
    const quoted = BigInt((await quoteAdvance(address, shares, termDays)).advance)
    min ??= withSlippage(quoted)
    max ??= withSlippageUp(quoted)
  }

  const args = [addr(address), i128(shares), u32(termDays), i128(min)]
  if (current) args.push(i128(max!), u32(terms.graceDays ?? 0))
  return buildInvokeXdr(address, contract, 'open_advance', args, advanceErrors)
}

/** `repay(user)` o `settle(user)` con el propio usuario como fuente. */
export function buildCloseAdvance(address: string, action: 'repay' | 'settle'): Promise<string> {
  return buildInvokeXdr(address, advanceContractId(), action, [addr(address)], advanceErrors)
}

/**
 * `close_with_shares(user, max_shares_kept)`: paga el adelanto con acciones de
 * la posición. Sin `maxSharesKept`, se estima con el valor actual más 0.5 %.
 */
export async function buildShareClose(address: string, maxSharesKept?: bigint): Promise<string> {
  const { position, shareClose } = await advancePosition(address)
  if (!position) throw new AdvanceError(422, ADVANCE_ERRORS[4])
  if (!shareClose) throw new AdvanceError(422, 'Este adelanto no se puede pagar con tu ahorro. Puedes repagarlo en USDC.')
  if (!shareClose.allowed) throw new AdvanceError(422, ADVANCE_ERRORS[22])
  return buildInvokeXdr(
    address,
    advanceContractId(),
    'close_with_shares',
    [addr(address), i128(maxSharesKept ?? BigInt(shareClose.maxSharesKept))],
    advanceErrors,
  )
}
