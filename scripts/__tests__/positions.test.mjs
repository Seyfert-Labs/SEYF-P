import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Address, Keypair, nativeToScVal } from '@stellar/stellar-sdk'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadState, missingAdvance, openPositions } from '../lib/positions.mjs'

const CONTRATO = 'CAIEYSYDFBBGGIRWC6FJMVQCSNZRCXQKIHW67Z56OM6FTWTHLLHU2GQM'
const OTRO = 'CCXGV4FVF6F64VZPCGKGIYCK2XD2CAK6A6LGCDXSN5NIW6N56KK2PURY'
const [ana, beto, caro] = Array.from({ length: 3 }, () => Keypair.random().publicKey())
const RETENCION = 120_960

/** RPC con eventos `advance_opened` y ventana de retención, como el real. */
function rpc(eventos, latest) {
  const oldest = Math.max(1, latest - RETENCION)
  return {
    pedidos: [],
    getHealth: async () => ({ latestLedger: latest, oldestLedger: oldest, ledgerRetentionWindow: RETENCION }),
    async getEvents({ startLedger, endLedger }) {
      if (startLedger < oldest) throw new Error('startLedger fuera de la ventana')
      this.pedidos.push(startLedger)
      return {
        latestLedger: latest,
        cursor: `${BigInt(endLedger) << 32n}-0`,
        events: eventos
          .filter((e) => e.ledger >= startLedger && e.ledger < endLedger)
          .map((e) => ({
            id: `${e.ledger}-${e.user}`,
            ledger: e.ledger,
            topic: [nativeToScVal('advance_opened', { type: 'symbol' }), new Address(e.user).toScVal()],
          })),
      }
    },
  }
}

const lector = (abiertas) => async (user) => abiertas[user] ?? null
const pos = (advance) => ({ advance: BigInt(advance) })

let dir
let stateFile
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'posiciones-'))
  stateFile = join(dir, 'sub', 'posiciones.json')
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const buscar = (server, abiertas, extra = {}) =>
  openPositions(server, { contractId: CONTRATO, stateFile, readPosition: lector(abiertas), ...extra })

describe('openPositions', () => {
  it('conserva una posición cuyo evento ya salió de la ventana del RPC', async () => {
    const eventos = [{ ledger: 1_000, user: ana }]
    await buscar(rpc(eventos, 2_000), { [ana]: pos(5) })
    // 30 días después, corriendo cada tanto, el evento ya no se puede leer.
    for (const latest of [100_000, 200_000, 300_000, 520_000]) {
      const r = await buscar(rpc(eventos, latest), { [ana]: pos(5) })
      expect(r.open.map((p) => p.user)).toEqual([ana])
    }
    // Sin archivo no aparece: es el caso que este archivo resuelve.
    const sinArchivo = await buscar(rpc(eventos, 520_000), { [ana]: pos(5) }, { stateFile: '' })
    expect(sinArchivo.open).toEqual([])
  })

  it('quita a quien cerró y lo vuelve a sumar si abre otra vez', async () => {
    await buscar(rpc([{ ledger: 1_000, user: ana }], 2_000), { [ana]: pos(5) })
    await buscar(rpc([], 10_000), {})
    expect(loadState(stateFile, CONTRATO).users).toEqual([])
    const r = await buscar(rpc([{ ledger: 15_000, user: ana }], 20_000), { [ana]: pos(7) })
    expect(r.open).toEqual([{ user: ana, position: pos(7) }])
  })

  it('relee la última hora por si un nodo atrasado no vio la posición', async () => {
    const eventos = [{ ledger: 9_990, user: beto }]
    expect((await buscar(rpc(eventos, 10_000), {})).open).toEqual([])
    expect((await buscar(rpc(eventos, 10_100), { [beto]: pos(3) })).open).toHaveLength(1)
  })

  it('no pierde a quien no se pudo leer', async () => {
    const server = rpc([{ ledger: 1_000, user: ana }, { ledger: 1_001, user: beto }], 2_000)
    const r = await openPositions(server, {
      contractId: CONTRATO,
      stateFile,
      readPosition: async (u) => {
        if (u === ana) throw new Error('RPC caído')
        return pos(1)
      },
    })
    expect(r.errors.map((e) => e.user)).toEqual([ana])
    expect(loadState(stateFile, CONTRATO).users).toEqual([ana, beto].sort())
  })

  it('suma los usuarios extra y no repite', async () => {
    const r = await buscar(
      rpc([{ ledger: 1_000, user: ana }], 2_000),
      { [ana]: pos(1), [caro]: pos(2) },
      { extraUsers: [ana, caro] },
    )
    expect(r.open.map((p) => p.user).sort()).toEqual([ana, caro].sort())
  })

  it('ignora un archivo dañado o de otro contrato', async () => {
    await buscar(rpc([{ ledger: 1_000, user: ana }], 2_000), { [ana]: pos(1) })
    expect(loadState(stateFile, OTRO)).toBeNull()
    writeFileSync(stateFile, '{"contract":')
    expect(loadState(stateFile, CONTRATO)).toBeNull()
    await buscar(rpc([{ ledger: 1_000, user: ana }], 2_000), { [ana]: pos(1) })
    expect(JSON.parse(readFileSync(stateFile, 'utf8')).users).toEqual([ana])
  })

  it('sigue aunque no pueda guardar el archivo', async () => {
    const aviso = vi.spyOn(console, 'error').mockImplementation(() => {})
    writeFileSync(join(dir, 'archivo'), '')
    const r = await buscar(rpc([{ ledger: 1_000, user: ana }], 2_000), { [ana]: pos(1) }, { stateFile: join(dir, 'archivo', 'x.json') })
    expect(r.open).toHaveLength(1)
    expect(aviso).toHaveBeenCalledOnce()
    aviso.mockRestore()
  })
})

describe('missingAdvance', () => {
  it('compara la lista con outstanding()', () => {
    const open = [{ user: ana, position: pos(5) }, { user: beto, position: pos(7) }]
    expect(missingAdvance(open, 12n)).toBe(0n)
    expect(missingAdvance(open, 20n)).toBe(8n)
  })
})
