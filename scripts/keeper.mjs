#!/usr/bin/env node
/**
 * keeper — liquida automáticamente los adelantos de `seyf_advance` cuyo
 * rendimiento ya cubre el adelanto.
 *
 * 1. Arma la lista de posiciones abiertas: las guardadas en `KEEPER_STATE_FILE`
 *    más los eventos `advance_opened` nuevos (RPC `getEvents`). La compara con
 *    `outstanding()` para notar si falta alguna.
 * 2. Por cada una simula `settle(user)`. `settle` no pide auth y el contrato
 *    solo lo deja pasar si V_now >= V_open + A: si la simulación falla, aún no
 *    toca. Si la posición tiene vencimiento y ya llegó, simula `settle_expired`.
 * 3. Si pasa (y no es dry-run), arma, firma con `KEEPER_SECRET`, envía y hace
 *    polling hasta tener el resultado.
 *
 * La llave del keeper solo paga comisiones: nunca recibe fondos de nadie.
 *
 * Env:
 *   NEXT_PUBLIC_STELLAR_NETWORK            testnet | mainnet (default testnet)
 *   NEXT_PUBLIC_STELLAR_ADVANCE_CONTRACT   C… del contrato seyf_advance
 *   SOROBAN_RPC_URL                        opcional (también NEXT_PUBLIC_SOROBAN_RPC_URL)
 *   KEEPER_SECRET                          S… de la cuenta que paga las comisiones
 *   KEEPER_STATE_FILE                      opcional; archivo con las posiciones abiertas
 *   KEEPER_START_LEDGER                    opcional; desde dónde buscar si no hay archivo
 *   KEEPER_EXTRA_USERS                     opcional; G… separados por coma (eventos que
 *                                          ya salieron de la ventana del RPC)
 *   KEEPER_DRY_RUN=1                       solo simula; KEEPER_SECRET es opcional
 *
 * Salida: 0 aunque no haya nada que liquidar; 2 por error de config; 1 por
 * error de RPC o si un envío falla.
 */

import {
  Account,
  Address,
  BASE_FEE,
  Contract,
  Keypair,
  Networks,
  StrKey,
  TransactionBuilder,
  rpc,
  scValToNative,
} from '@stellar/stellar-sdk'
import { missingAdvance, openPositions } from './lib/positions.mjs'

// --- interfaz del contrato ---------------------------------------------------
// Si el frente C cambia nombres, solo se toca este bloque.
const IFACE = {
  settleFn: 'settle', // settle(user: Address) -> Result<(), Error>
  expiredFn: 'settle_expired', // settle_expired(user: Address), solo en contratos con vencimiento
  outstandingFn: 'outstanding', // outstanding() -> i128
  positionFn: 'position', // position(user: Address) -> Option<Position>
  errors: {
    1: 'Paused',
    2: 'NotAllowed',
    3: 'PositionExists',
    4: 'NoPosition',
    5: 'YieldNotCovered',
    6: 'TermOutOfRange',
    7: 'ZeroShares',
    8: 'ExceedsLtv',
    9: 'ExceedsUserCap',
    10: 'ExceedsGlobalCap',
    11: 'InsufficientLiquidity',
    12: 'AdvanceBelowMin',
    13: 'InvalidParams',
    14: 'InvalidAmount',
    15: 'NoPendingAdmin',
    16: 'InvalidVaultValue',
    17: 'MathOverflow',
    21: 'NotExpired',
    22: 'RecoveryAboveMax',
  },
}

class ConfigError extends Error {}

const env = (k) => (process.env[k] ?? '').trim()
const log = (...a) => console.log(...a)

function loadConfig() {
  const network = env('NEXT_PUBLIC_STELLAR_NETWORK') || 'testnet'
  if (network !== 'testnet' && network !== 'mainnet') {
    throw new ConfigError(`NEXT_PUBLIC_STELLAR_NETWORK inválida: "${network}" (testnet | mainnet)`)
  }

  const contractId = env('NEXT_PUBLIC_STELLAR_ADVANCE_CONTRACT')
  if (!StrKey.isValidContract(contractId)) {
    throw new ConfigError('NEXT_PUBLIC_STELLAR_ADVANCE_CONTRACT falta o no es un C… válido')
  }

  const rpcUrl =
    env('SOROBAN_RPC_URL') ||
    env('NEXT_PUBLIC_SOROBAN_RPC_URL') ||
    (network === 'mainnet' ? 'https://mainnet.sorobanrpc.com' : 'https://soroban-testnet.stellar.org')

  const dryRun = ['1', 'true', 'yes'].includes(env('KEEPER_DRY_RUN').toLowerCase())

  let keypair = null
  const secret = env('KEEPER_SECRET')
  if (secret) {
    try {
      keypair = Keypair.fromSecret(secret)
    } catch {
      throw new ConfigError('KEEPER_SECRET no es una llave secreta S… válida')
    }
  } else if (!dryRun) {
    throw new ConfigError('KEEPER_SECRET es obligatoria fuera de dry-run')
  }

  const startRaw = env('KEEPER_START_LEDGER')
  let startLedger = null
  if (startRaw) {
    startLedger = Number(startRaw)
    if (!Number.isInteger(startLedger) || startLedger <= 0) {
      throw new ConfigError(`KEEPER_START_LEDGER inválido: "${startRaw}"`)
    }
  }

  const extraUsers = env('KEEPER_EXTRA_USERS')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  for (const u of extraUsers) {
    if (!StrKey.isValidEd25519PublicKey(u) && !StrKey.isValidContract(u)) {
      throw new ConfigError(`KEEPER_EXTRA_USERS tiene una dirección inválida: "${u}"`)
    }
  }

  return {
    network,
    passphrase: network === 'mainnet' ? Networks.PUBLIC : Networks.TESTNET,
    contractId,
    rpcUrl,
    dryRun,
    keypair,
    startLedger,
    extraUsers,
    stateFile: env('KEEPER_STATE_FILE'),
  }
}

// --- contrato ----------------------------------------------------------------

function contractErrorName(message) {
  const m = /Error\(Contract, #(\d+)\)/.exec(message ?? '')
  if (!m) return null
  return `${IFACE.errors[m[1]] ?? 'desconocido'} (#${m[1]})`
}

function shortReason(message) {
  return (
    contractErrorName(message) ??
    String(message ?? 'sin detalle')
      .split('\n')[0]
      .slice(0, 160)
  )
}

async function buildCall(server, cfg, sourcePublicKey, fn, ...users) {
  const source = cfg.keypair
    ? await server.getAccount(sourcePublicKey)
    : new Account(sourcePublicKey, '0') // dry-run sin llave: la simulación no valida la secuencia
  const contract = new Contract(cfg.contractId)
  return new TransactionBuilder(source, { fee: BASE_FEE, networkPassphrase: cfg.passphrase })
    .addOperation(contract.call(fn, ...users.map((u) => new Address(u).toScVal())))
    .setTimeout(60)
    .build()
}

async function read(server, cfg, sourcePublicKey, fn, ...users) {
  const tx = await buildCall(server, cfg, sourcePublicKey, fn, ...users)
  const sim = await server.simulateTransaction(tx)
  if (rpc.Api.isSimulationError(sim)) throw new Error(shortReason(sim.error))
  const retval = sim.result?.retval
  return retval ? (scValToNative(retval) ?? null) : null
}

async function submitAndWait(server, tx) {
  const sent = await server.sendTransaction(tx)
  if (sent.status === 'ERROR' || sent.status === 'TRY_AGAIN_LATER') {
    const code = sent.errorResult?.result().switch().name ?? sent.status
    throw new Error(`sendTransaction ${sent.status}: ${code}`)
  }
  const got = await server.pollTransaction(sent.hash, {
    attempts: 30,
    sleepStrategy: () => 2000,
  })
  return { hash: sent.hash, status: got.status, ledger: got.ledger }
}

/** Con dos keepers a la vez, el segundo envío falla aunque la posición ya cerró. */
async function closedByOther(readPosition, user) {
  const closed = (await readPosition(user).catch(() => undefined)) === null
  if (closed) log(`- ${user} · otra transacción ya cerró la posición`)
  return closed
}

// --- main --------------------------------------------------------------------

async function main() {
  const cfg = loadConfig()
  const server = new rpc.Server(cfg.rpcUrl, { allowHttp: cfg.rpcUrl.startsWith('http://') })
  const sourcePublicKey = cfg.keypair ? cfg.keypair.publicKey() : Keypair.random().publicKey()

  log(
    `keeper · red=${cfg.network} · contrato=${cfg.contractId} · rpc=${cfg.rpcUrl}` +
      ` · ${cfg.dryRun ? 'DRY-RUN' : 'envío real'}` +
      ` · keeper=${cfg.keypair ? sourcePublicKey : '(sin llave)'}`,
  )

  const readPosition = (user) => read(server, cfg, sourcePublicKey, IFACE.positionFn, user)
  const found = await openPositions(server, { ...cfg, readPosition })
  log(
    `eventos advance_opened: ${found.events} en ledgers ${found.start}..${found.latest}` +
      ` · lista guardada: ${found.fromState ?? 'no hay'}` +
      ` · candidatos: ${found.candidates.length} · posiciones abiertas: ${found.open.length}`,
  )
  for (const { user, error } of found.errors) log(`- ${user} · position falló: ${shortReason(error?.message)}`)

  const missing = missingAdvance(found.open, await read(server, cfg, sourcePublicKey, IFACE.outstandingFn))
  if (missing > 0n) {
    log(
      `AVISO: faltan posiciones por ${missing} unidades frente a outstanding().` +
        ' Agrega a esos usuarios en KEEPER_EXTRA_USERS.',
    )
  }

  let settled = 0
  let ready = 0
  let failures = found.errors.length
  for (const { user, position } of found.open) {
    const info = `A=${position.advance} V_open=${position.value_at_open}`

    let fn = IFACE.settleFn
    let tx = await buildCall(server, cfg, sourcePublicKey, fn, user)
    let sim = await server.simulateTransaction(tx)
    const expiresAt = Number(position.expires_at ?? 0)
    if (rpc.Api.isSimulationError(sim) && expiresAt > 0 && Date.now() / 1000 >= expiresAt) {
      log(`- ${user} · ${info} · settle no procede: ${shortReason(sim.error)}; ya venció`)
      fn = IFACE.expiredFn
      tx = await buildCall(server, cfg, sourcePublicKey, fn, user)
      sim = await server.simulateTransaction(tx)
    }
    if (rpc.Api.isSimulationError(sim)) {
      log(`- ${user} · ${info} · ${fn} no procede: ${shortReason(sim.error)}`)
      continue
    }
    ready++
    if (cfg.dryRun) {
      log(`✓ ${user} · ${info} · ${fn} simulado OK (dry-run, no se envía)`)
      continue
    }

    try {
      const prepared = rpc.assembleTransaction(tx, sim).build()
      prepared.sign(cfg.keypair)
      const res = await submitAndWait(server, prepared)
      if (res.status === rpc.Api.GetTransactionStatus.SUCCESS) {
        settled++
        log(`✓ ${user} · ${info} · ${fn} OK · ledger ${res.ledger} · hash ${res.hash}`)
      } else {
        if (await closedByOther(readPosition, user)) continue
        failures++
        log(`✗ ${user} · ${fn} ${res.status} · hash ${res.hash}`)
      }
    } catch (err) {
      if (await closedByOther(readPosition, user)) continue
      failures++
      log(`✗ ${user} · envío falló: ${shortReason(err?.message)}`)
    }
  }

  log(
    `resumen: ${found.open.length} posiciones · ${ready} liquidables` +
      (cfg.dryRun ? '' : ` · ${settled} liquidados · ${failures} fallidos`),
  )
  return failures > 0 ? 1 : 0
}

main().then(
  (code) => process.exit(code),
  (err) => {
    if (err instanceof ConfigError) {
      console.error(`config: ${err.message}`)
      process.exit(2)
    }
    console.error(`rpc: ${shortReason(err?.message ?? String(err))}`)
    process.exit(1)
  },
)
