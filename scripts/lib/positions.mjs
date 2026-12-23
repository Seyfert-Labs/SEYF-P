/**
 * Lista de usuarios con adelanto abierto que sobrevive a la ventana de eventos
 * del RPC (~7 días). Se guarda en un archivo (`KEEPER_STATE_FILE`): cada corrida
 * lee solo los eventos nuevos, los suma a la lista y quita a quien ya cerró.
 *
 * El archivo es un caché, no la fuente de verdad: `missingAdvance` compara los
 * adelantos de la lista con `outstanding()` del contrato, y así se nota si falta
 * alguna posición (archivo perdido, hueco de eventos).
 */

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { fetchOpenedUsers, resolveStartLedger } from './advance-events.mjs'

// Cada corrida relee la última hora (~5 s por ledger): si un nodo atrasado del
// RPC respondió que una posición recién abierta no existe, se vuelve a revisar.
const OVERLAP_LEDGERS = 720

/** Lee el archivo. `null` si no existe, está dañado o es de otro contrato. */
export function loadState(file, contractId) {
  if (!file) return null
  try {
    const s = JSON.parse(readFileSync(file, 'utf8'))
    const ok = s.contract === contractId && Number.isInteger(s.ledger) && s.ledger > 0 && Array.isArray(s.users)
    return ok ? { ledger: s.ledger, users: s.users.map(String) } : null
  } catch {
    return null
  }
}

/** Escribe por reemplazo, para no dejar un archivo a medias. */
export function saveState(file, contractId, ledger, users) {
  if (!file) return
  try {
    mkdirSync(dirname(file), { recursive: true })
    const tmp = `${file}.tmp`
    writeFileSync(tmp, `${JSON.stringify({ contract: contractId, ledger, users: [...users].sort() }, null, 2)}\n`)
    renameSync(tmp, file)
  } catch (e) {
    // Sin archivo se sigue: liquidar importa más que guardar la lista.
    console.error(`AVISO: no se pudo guardar la lista de posiciones: ${e.message}`)
  }
}

/**
 * Posiciones abiertas del contrato.
 *
 * `readPosition(user)` devuelve la posición, `null` si no hay, o lanza si no se
 * pudo leer. Quien no se pudo leer sigue en la lista y se informa en `errors`.
 */
export async function openPositions(server, { contractId, stateFile, startLedger = null, extraUsers = [], readPosition }) {
  const state = loadState(stateFile, contractId)
  const requested = state ? Math.max(1, state.ledger - OVERLAP_LEDGERS) : startLedger
  const { start, latest, clamped } = await resolveStartLedger(server, requested)
  const { users: fromEvents, events } = await fetchOpenedUsers(server, contractId, start, latest)

  const candidates = [...new Set([...(state?.users ?? []), ...fromEvents, ...extraUsers])]
  const open = []
  const errors = []
  for (const user of candidates) {
    try {
      const position = await readPosition(user)
      if (position) open.push({ user, position })
    } catch (error) {
      errors.push({ user, error })
    }
  }
  saveState(stateFile, contractId, latest, [...open.map((p) => p.user), ...errors.map((p) => p.user)])
  return { open, errors, candidates, events, start, latest, clamped, fromState: state?.users.length ?? null }
}

/** Adelantos del contrato que no están en la lista, en unidades mínimas. */
export function missingAdvance(open, outstanding) {
  const known = open.reduce((sum, { position }) => sum + BigInt(position.advance), 0n)
  return BigInt(outstanding) - known
}
