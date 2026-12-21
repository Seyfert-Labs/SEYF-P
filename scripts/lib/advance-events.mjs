/**
 * Usuarios con adelanto abierto en seyf_advance, a partir de los eventos
 * `advance_opened` del contrato (RPC `getEvents`). Lo usan el keeper y el monitor.
 */

import { Address, nativeToScVal } from '@stellar/stellar-sdk'

export const OPENED_EVENT_TOPIC = 'advance_opened'

// ~7 días de ledgers a 5 s: lo que guarda un RPC por defecto.
const DEFAULT_RETENTION = 120_960
const EVENTS_PAGE = 100
// Cada `getEvents` escanea un tramo acotado de ledgers (10 000 en
// mainnet.sorobanrpc.com) y responde con un cursor aunque no encuentre nada.
// Se pide el rango en tramos de ese tamaño, en paralelo.
const CHUNK_LEDGERS = 10_000
// Tope de páginas por tramo, por si el proveedor escanea menos de CHUNK_LEDGERS.
const MAX_PAGES_PER_CHUNK = 20

/** Primer ledger que el RPC todavía puede servir. */
export async function resolveStartLedger(server, requested) {
  const health = await server.getHealth()
  const latest = health.latestLedger ?? (await server.getLatestLedger()).sequence
  const window = health.ledgerRetentionWindow || DEFAULT_RETENTION
  // Margen: mientras corre el keeper el RPC sigue podando ledgers viejos.
  const oldest = Math.max(health.oldestLedger ?? 0, latest - window) + 10
  if (requested == null) return { start: oldest, latest, clamped: false }
  if (requested < oldest) return { start: oldest, latest, clamped: true }
  return { start: Math.min(requested, latest), latest, clamped: false }
}

/** Ledger al que apunta un cursor de `getEvents` (TOID: el ledger va en los 32 bits altos). */
function cursorLedger(cursor) {
  return Number(BigInt(cursor.split('-')[0]) >> 32n)
}

/** Eventos con ledger en [start, end). Un cursor no admite `endLedger`, así que se filtra aquí. */
async function eventsInRange(server, filters, start, end) {
  const out = []
  let request = { filters, startLedger: start, endLedger: end, limit: EVENTS_PAGE }
  for (let page = 0; page < MAX_PAGES_PER_CHUNK; page++) {
    const res = await server.getEvents(request)
    out.push(...res.events.filter((ev) => ev.ledger >= start && ev.ledger < end))
    // Una página vacía no es el final: el RPC corta el escaneo y devuelve un
    // cursor. Se termina cuando el cursor alcanza el final del tramo.
    if (!res.cursor || cursorLedger(res.cursor) >= Math.min(end, res.latestLedger) - 1) return out
    request = { filters, cursor: res.cursor, limit: EVENTS_PAGE }
  }
  throw new Error(`getEvents no terminó el tramo ${start}–${end} en ${MAX_PAGES_PER_CHUNK} páginas`)
}

export async function fetchOpenedUsers(server, contractId, startLedger, latestLedger) {
  const topic = nativeToScVal(OPENED_EVENT_TOPIC, { type: 'symbol' }).toXDR('base64')
  const filters = [{ type: 'contract', contractIds: [contractId], topics: [[topic, '*']] }]
  const last = latestLedger + 1
  const chunks = []
  for (let start = startLedger; start < last; start += CHUNK_LEDGERS) {
    chunks.push(eventsInRange(server, filters, start, Math.min(start + CHUNK_LEDGERS, last)))
  }

  const seen = new Set()
  const users = new Set()
  for (const ev of (await Promise.all(chunks)).flat()) {
    if (seen.has(ev.id)) continue
    seen.add(ev.id)
    const userTopic = ev.topic?.[1]
    if (!userTopic) continue
    users.add(Address.fromScVal(userTopic).toString())
  }
  return { users: [...users], events: seen.size }
}
