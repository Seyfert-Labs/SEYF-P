import 'server-only'

/**
 * Cierres de un usuario que no son `repay`, leídos de los eventos del contrato:
 * `settle` (`advance_settled`) y, en la versión de diciembre, el pago con acciones
 * (`advance_closed`), firmado por el usuario o por vencimiento.
 *
 * `settle` lo firma el keeper (o cualquiera), así que Horizon no lo lista entre
 * las operaciones del usuario: la cuenta solo aparece como topic del evento. Al
 * pagar con acciones tampoco se mueve USDC, y el monto sale del evento. El RPC guarda eventos durante su `ledgerRetentionWindow`
 * (~7 días en mainnet); una liquidación más vieja ya no se puede leer.
 */

import { Address, nativeToScVal, scValToNative, type rpc } from '@stellar/stellar-sdk'
import { advanceContractId } from '@/lib/advance/config'
import { sorobanServer } from '@/lib/advance/soroban'

const SETTLED_TOPIC = nativeToScVal('advance_settled', { type: 'symbol' }).toXDR('base64')
const CLOSED_TOPIC = nativeToScVal('advance_closed', { type: 'symbol' }).toXDR('base64')

/** Ventana de retención por defecto de Stellar RPC (7 días de ledgers de ~5 s). */
const DEFAULT_RETENTION_LEDGERS = 120_960

/** Margen sobre el ledger más viejo: el RPC sigue podando mientras se pagina. */
const RETENTION_MARGIN_LEDGERS = 10

/**
 * Cada `getEvents` escanea un tramo acotado de ledgers (10 000 en
 * mainnet.sorobanrpc.com) y responde con un cursor aunque no encuentre nada.
 * Se pide la ventana en tramos de ese tamaño, en paralelo.
 */
const CHUNK_LEDGERS = 10_000

const PAGE_LIMIT = 100
/** Tope de páginas por tramo, por si el proveedor escanea menos de `CHUNK_LEDGERS`. */
const MAX_PAGES_PER_CHUNK = 20

/** Montos en unidades mínimas (7 decimales), como en `src/lib/advance/contract.ts`. */
export type AdvanceSettledEvent = {
  id: string
  txHash: string
  ledger: number
  closedAt: string
  /** `yield`: lo cubrió el rendimiento. `shares`: lo pagó con su ahorro. `expired`: igual, por vencimiento. */
  paidWith: 'yield' | 'shares' | 'expired'
  /** USDC que cobró la tesorería. Si se pagó con acciones, el adelanto que saldaron. */
  recovered: string
  sharesRedeemed: string
  sharesReturned: string
}

function toSettledEvent(ev: rpc.Api.EventResponse): AdvanceSettledEvent | null {
  const data = scValToNative(ev.value) as Record<string, unknown> | null
  const closed = ev.topic[0]?.toXDR('base64') === CLOSED_TOPIC
  const recovered = closed ? data?.advance : data?.recovered
  const redeemed = closed ? data?.shares_kept : data?.shares_redeemed
  const returned = data?.shares_returned
  if (typeof recovered !== 'bigint' || typeof redeemed !== 'bigint' || typeof returned !== 'bigint') {
    console.error('[advance/events] evento de cierre con forma inesperada:', ev.id)
    return null
  }
  return {
    id: ev.id,
    txHash: ev.txHash,
    ledger: ev.ledger,
    closedAt: ev.ledgerClosedAt,
    paidWith: !closed ? 'yield' : data?.expired === true ? 'expired' : 'shares',
    recovered: recovered.toString(),
    sharesRedeemed: redeemed.toString(),
    sharesReturned: returned.toString(),
  }
}

/** Ledger al que apunta un cursor de `getEvents` (TOID: el ledger va en los 32 bits altos). */
function cursorLedger(cursor: string): number {
  return Number(BigInt(cursor.split('-')[0]) >> 32n)
}

/** Eventos con ledger en [start, end). Un cursor no admite `endLedger`, así que se filtra aquí. */
async function eventsInRange(
  server: rpc.Server,
  filters: rpc.Api.EventFilter[],
  start: number,
  end: number,
): Promise<rpc.Api.EventResponse[]> {
  const out: rpc.Api.EventResponse[] = []
  let request: rpc.Api.GetEventsRequest = { filters, startLedger: start, endLedger: end, limit: PAGE_LIMIT }
  for (let page = 0; page < MAX_PAGES_PER_CHUNK; page++) {
    const res = await server.getEvents(request)
    out.push(...res.events.filter((ev) => ev.ledger >= start && ev.ledger < end))
    // Una página vacía no es el final: el RPC corta el escaneo y devuelve un
    // cursor. Se termina cuando el cursor alcanza el final del tramo.
    if (!res.cursor || cursorLedger(res.cursor) >= Math.min(end, res.latestLedger) - 1) return out
    request = { filters, cursor: res.cursor, limit: PAGE_LIMIT }
  }
  throw new Error(`getEvents no terminó el tramo ${start}–${end} en ${MAX_PAGES_PER_CHUNK} páginas`)
}

export type EventScan = {
  events: rpc.Api.EventResponse[]
  /** Primer ledger escaneado: el pedido, o el inicio de la ventana del RPC si es más viejo. */
  firstLedger: number
  latestLedger: number
}

/**
 * Eventos del contrato de adelanto que coinciden con `topics`, desde `fromLedger`
 * (o desde el inicio de la ventana del RPC) hasta el último ledger. Sin
 * duplicados y del más viejo al más nuevo.
 */
export async function scanAdvanceEvents(topics: string[][], fromLedger = 0): Promise<EventScan> {
  const server = sorobanServer()
  const filters: rpc.Api.EventFilter[] = [
    { type: 'contract', contractIds: [advanceContractId()], topics },
  ]

  const health = await server.getHealth()
  const retention = health.ledgerRetentionWindow || DEFAULT_RETENTION_LEDGERS
  const windowStart =
    Math.max(health.oldestLedger ?? 0, health.latestLedger - retention) + RETENTION_MARGIN_LEDGERS
  const first = Math.max(windowStart, fromLedger)
  const last = health.latestLedger + 1

  const chunks: Promise<rpc.Api.EventResponse[]>[] = []
  for (let start = first; start < last; start += CHUNK_LEDGERS) {
    chunks.push(eventsInRange(server, filters, start, Math.min(start + CHUNK_LEDGERS, last)))
  }

  const seen = new Set<string>()
  const events = (await Promise.all(chunks)).flat().filter((ev) => {
    if (seen.has(ev.id)) return false
    seen.add(ev.id)
    return true
  })
  events.sort((a, b) => a.ledger - b.ledger || a.id.localeCompare(b.id))
  return { events, firstLedger: first, latestLedger: health.latestLedger }
}

/** Cierres de `user` (salvo `repay`) dentro de la ventana del RPC, de la más vieja a la más nueva. */
export async function settledEvents(user: string): Promise<AdvanceSettledEvent[]> {
  const topic = new Address(user).toScVal().toXDR('base64')
  const { events } = await scanAdvanceEvents([
    [SETTLED_TOPIC, topic],
    [CLOSED_TOPIC, topic],
  ])
  return events.map(toSettledEvent).filter((e): e is AdvanceSettledEvent => e !== null)
}
