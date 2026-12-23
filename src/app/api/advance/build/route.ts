import { NextResponse } from 'next/server'
import { z } from 'zod'
import { buildCloseAdvance, buildOpenAdvance, buildShareClose } from '@/lib/advance/contract'
import { accountSchema, badRequest, errorResponse, graceDaysSchema, noStore, termDaysSchema, unitsSchema } from '@/lib/advance/http'
import { rateLimitResponse } from '@/lib/seyf/guards'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const bodySchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('open'),
    address: accountSchema,
    shares: unitsSchema,
    termDays: termDaysSchema,
    minAdvance: unitsSchema.optional(),
    maxAdvance: unitsSchema.optional(),
    graceDays: graceDaysSchema.optional(),
  }),
  z.object({ action: z.literal('repay'), address: accountSchema }),
  z.object({ action: z.literal('settle'), address: accountSchema }),
  z.object({ action: z.literal('close'), address: accountSchema, maxSharesKept: unitsSchema.optional() }),
])

/**
 * POST /api/advance/build
 *   { action: 'open', address, shares, termDays, minAdvance?, maxAdvance?, graceDays? }
 *   { action: 'repay' | 'settle', address }
 *   { action: 'close', address, maxSharesKept? }   paga el adelanto con acciones del ahorro
 * Devuelve el XDR preparado y sin firmar; el usuario lo firma con Pollar y se
 * envía por /api/stellar/sponsor/submit.
 */
export async function POST(request: Request) {
  const limited = await rateLimitResponse(request, 'advance/build', { limit: 30, windowSec: 60 })
  if (limited) return limited

  const parsed = bodySchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return badRequest(parsed.error)

  try {
    const body = parsed.data
    const xdr =
      body.action === 'open'
        ? await buildOpenAdvance(body.address, body.shares, body.termDays, body)
        : body.action === 'close'
          ? await buildShareClose(body.address, body.maxSharesKept)
          : await buildCloseAdvance(body.address, body.action)
    return NextResponse.json({ xdr }, { headers: noStore })
  } catch (e) {
    return errorResponse(e, 'advance/build')
  }
}
