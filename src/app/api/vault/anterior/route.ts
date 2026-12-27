import { NextResponse } from 'next/server'
import { z } from 'zod'
import { previousVaultContractId } from '@/lib/advance/config'
import { accountSchema, badRequest, errorResponse, noStore } from '@/lib/advance/http'
import { buildVaultWithdraw, vaultPosition } from '@/lib/advance/vault'
import { rateLimitResponse } from '@/lib/seyf/guards'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const schema = z.object({ address: accountSchema })

/**
 * GET /api/vault/anterior?address=G…
 * Ahorro de la cuenta en el vault anterior; `position: null` si no hay vault anterior.
 */
export async function GET(request: Request) {
  const limited = await rateLimitResponse(request, 'vault/anterior', { limit: 120, windowSec: 60 })
  if (limited) return limited

  const parsed = schema.safeParse(Object.fromEntries(new URL(request.url).searchParams))
  if (!parsed.success) return badRequest(parsed.error)

  try {
    const vault = previousVaultContractId()
    const position = vault ? await vaultPosition(parsed.data.address, vault) : null
    return NextResponse.json({ position }, { headers: noStore })
  } catch (e) {
    return errorResponse(e, 'vault/anterior')
  }
}

/**
 * POST /api/vault/anterior { address }
 * XDR sin firmar que retira todo el ahorro del vault anterior a la misma cuenta.
 * Es la única operación que se arma para ese vault: no hay depósitos.
 */
export async function POST(request: Request) {
  const limited = await rateLimitResponse(request, 'vault/anterior/build', { limit: 30, windowSec: 60 })
  if (limited) return limited

  const parsed = schema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return badRequest(parsed.error)

  try {
    const { address } = parsed.data
    const vault = previousVaultContractId()
    const shares = vault ? BigInt((await vaultPosition(address, vault)).shares) : 0n
    if (!vault || shares <= 0n) {
      return NextResponse.json({ error: 'No tienes ahorro anterior por retirar.' }, { status: 409, headers: noStore })
    }
    return NextResponse.json({ xdr: await buildVaultWithdraw(address, shares, vault) }, { headers: noStore })
  } catch (e) {
    return errorResponse(e, 'vault/anterior')
  }
}
