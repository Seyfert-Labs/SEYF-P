#!/usr/bin/env node
/**
 * monitor — revisa la operación de SEYF en mainnet y abre un issue con la
 * etiqueta `alerta` por cada problema (tarea 1.14). Plan: docs/monitoring.md.
 *
 * Revisa:
 *   sponsor-xlm    XLM del sponsor (paga reservas y comisiones de los usuarios)
 *   keeper-xlm     XLM del keeper (paga las comisiones de `settle`)
 *   keeper-run     última corrida exitosa del keeper (worker de Railway o workflow)
 *   contrato       seyf_advance pausado o tesorería por debajo del mínimo
 *   adelanto-vencido  posiciones abiertas mucho después de su desbloqueo estimado
 *   posiciones     la lista de posiciones abiertas cuadra con outstanding()
 *   web            www.seyf.app/app responde 200
 *   api            /health de Seyf-API (si MONITOR_API_URL está definida)
 *
 * Sin GITHUB_TOKEN solo imprime. Con MONITOR_REPORT=1 abre, actualiza y cierra
 * issues: uno por alerta, sin repetir. Un issue se cierra solo cuando la
 * revisión vuelve a pasar.
 *
 * MONITOR_SIMULATE=sponsor-xlm,keeper-run,…  fuerza esas alertas con el prefijo
 * «Simulacro» y la etiqueta `simulacro`, para probar el aviso sin un incidente
 * real. Las corridas normales no las cierran.
 *
 * Env (todas públicas; ninguna llave):
 *   NEXT_PUBLIC_STELLAR_NETWORK (mainnet), NEXT_PUBLIC_STELLAR_ADVANCE_CONTRACT, KEEPER_START_LEDGER, KEEPER_EXTRA_USERS,
 *   KEEPER_STATE_FILE, MONITOR_WORKER_URL (si se define, keeper-run lee su /health),
 *   SOROBAN_RPC_URL, MONITOR_SPONSOR_ACCOUNT, MONITOR_KEEPER_ACCOUNT,
 *   MONITOR_SPONSOR_MIN_XLM (10), MONITOR_KEEPER_MIN_XLM (1),
 *   MONITOR_TREASURY_MIN (5000000 = 0.5 USDC), MONITOR_KEEPER_MAX_HOURS (6),
 *   MONITOR_OVERDUE_GRACE_HOURS (48), MONITOR_WEB_URL, MONITOR_API_URL.
 *
 * Salida: 0 aunque haya alertas (el aviso es el issue); 1 si el monitor falla.
 */

import { Account, Address, Contract, Keypair, Networks, StrKey, TransactionBuilder, rpc, scValToNative } from '@stellar/stellar-sdk'
import { missingAdvance, openPositions } from './lib/positions.mjs'

const env = (k, d = '') => (process.env[k] ?? '').trim() || d
const num = (k, d) => {
  const v = Number(env(k, String(d)))
  if (!Number.isFinite(v)) throw new Error(`${k} no es un número`)
  return v
}

const NETWORK = env('NEXT_PUBLIC_STELLAR_NETWORK', 'mainnet')
const TESTNET = NETWORK === 'testnet'
const HORIZON = TESTNET ? 'https://horizon-testnet.stellar.org' : 'https://horizon.stellar.org'
const cfg = {
  contract: env('NEXT_PUBLIC_STELLAR_ADVANCE_CONTRACT'),
  rpcUrl: env('SOROBAN_RPC_URL', TESTNET ? 'https://soroban-testnet.stellar.org' : 'https://mainnet.sorobanrpc.com'),
  startLedger: env('KEEPER_START_LEDGER') ? Number(env('KEEPER_START_LEDGER')) : null,
  extraUsers: env('KEEPER_EXTRA_USERS').split(',').map((s) => s.trim()).filter(Boolean),
  stateFile: env('KEEPER_STATE_FILE'),
  workerUrl: env('MONITOR_WORKER_URL').replace(/\/+$/, ''),
  sponsor: env('MONITOR_SPONSOR_ACCOUNT'),
  keeper: env('MONITOR_KEEPER_ACCOUNT'),
  sponsorMinXlm: num('MONITOR_SPONSOR_MIN_XLM', 10),
  keeperMinXlm: num('MONITOR_KEEPER_MIN_XLM', 1),
  treasuryMin: BigInt(env('MONITOR_TREASURY_MIN', '5000000')),
  keeperMaxHours: num('MONITOR_KEEPER_MAX_HOURS', 6),
  overdueGraceHours: num('MONITOR_OVERDUE_GRACE_HOURS', 48),
  webUrl: env('MONITOR_WEB_URL', 'https://www.seyf.app/app'),
  apiUrl: env('MONITOR_API_URL').replace(/\/+$/, ''),
  simulate: new Set(env('MONITOR_SIMULATE').split(',').map((s) => s.trim()).filter(Boolean)),
  report: env('MONITOR_REPORT') === '1',
  token: env('GITHUB_TOKEN'),
  repo: env('GITHUB_REPOSITORY'),
}

const usdc = (v) => (Number(v) / 1e7).toFixed(2)
const fetchJson = async (url, init) => {
  const r = await fetch(url, { ...init, signal: AbortSignal.timeout(20_000) })
  if (!r.ok) throw new Error(`${url} → HTTP ${r.status}`)
  return r.json()
}

// --- revisiones: cada una devuelve null (bien) o el texto de la alerta -------

async function xlmBalance(account) {
  const acc = await fetchJson(`${HORIZON}/accounts/${account}`)
  return Number(acc.balances.find((b) => b.asset_type === 'native')?.balance ?? 0)
}

async function checkXlm(account, min, rol) {
  if (!StrKey.isValidEd25519PublicKey(account)) return `Falta configurar la cuenta del ${rol} (variable del monitor).`
  const xlm = await xlmBalance(account)
  return xlm < min
    ? `El ${rol} \`${account}\` tiene **${xlm.toFixed(2)} XLM**, debajo del mínimo de ${min} XLM. Recárgalo desde una cuenta del equipo.`
    : null
}

async function checkKeeperRun() {
  if (cfg.workerUrl) {
    return checkHttp(`${cfg.workerUrl}/health`, (r, body) =>
      r.ok ? null : `El worker del keeper respondió HTTP ${r.status}: ${body.slice(0, 300)}. Los adelantos cubiertos podrían no estarse liquidando.`,
    )
  }
  if (!cfg.token || !cfg.repo) return null // sin API de GitHub (corrida local): se omite
  const data = await fetchJson(
    `https://api.github.com/repos/${cfg.repo}/actions/workflows/keeper.yml/runs?per_page=20&status=completed`,
    { headers: { authorization: `Bearer ${cfg.token}`, accept: 'application/vnd.github+json' } },
  )
  const ok = data.workflow_runs.find((r) => r.conclusion === 'success')
  if (!ok) return 'El workflow Keeper no tiene corridas exitosas recientes.'
  const hours = (Date.now() - Date.parse(ok.updated_at)) / 3_600_000
  return hours > cfg.keeperMaxHours
    ? `La última corrida exitosa del Keeper fue hace **${hours.toFixed(1)} h** (máximo ${cfg.keeperMaxHours} h): ${ok.html_url}. Los adelantos cubiertos no se están liquidando.`
    : null
}

async function readContract(server, fn, ...args) {
  const source = new Account(Keypair.random().publicKey(), '0')
  const tx = new TransactionBuilder(source, { fee: '100', networkPassphrase: TESTNET ? Networks.TESTNET : Networks.PUBLIC })
    .addOperation(new Contract(cfg.contract).call(fn, ...args))
    .setTimeout(60)
    .build()
  const sim = await server.simulateTransaction(tx)
  if (rpc.Api.isSimulationError(sim)) throw new Error(`${fn}: ${String(sim.error).split('\n')[0]}`)
  return sim.result?.retval ? scValToNative(sim.result.retval) : null
}

async function checkContract(server) {
  const [paused, treasury] = await Promise.all([readContract(server, 'is_paused'), readContract(server, 'treasury')])
  const issues = []
  if (paused) issues.push('El contrato **está pausado**: nadie puede abrir adelantos (repay sigue funcionando).')
  if (BigInt(treasury) < cfg.treasuryMin) {
    issues.push(`La tesorería tiene **${usdc(treasury)} USDC**, debajo del mínimo de ${usdc(cfg.treasuryMin)} USDC. Los adelantos nuevos fallarán.`)
  }
  return issues.length ? issues.join('\n\n') : null
}

let positionsOnce
/** Las posiciones abiertas se leen una sola vez por corrida. */
const positions = (server) =>
  (positionsOnce ??= openPositions(server, {
    contractId: cfg.contract,
    stateFile: cfg.stateFile,
    startLedger: cfg.startLedger,
    extraUsers: cfg.extraUsers,
    readPosition: (user) => readContract(server, 'position', new Address(user).toScVal()),
  }))

async function checkPositions(server) {
  const { open, errors } = await positions(server)
  if (errors.length) return `No se pudieron leer ${errors.length} posición(es): ${errors[0].error.message}`
  const missing = missingAdvance(open, await readContract(server, 'outstanding'))
  return missing > 0n
    ? `El contrato tiene **${usdc(missing)} USDC** (${missing} unidades) en adelantos que no están en la lista de posiciones. El keeper no los va a liquidar. Buscar a esos usuarios en los eventos \`advance_opened\` y agregarlos a \`KEEPER_EXTRA_USERS\`.`
    : null
}

async function checkOverdue(server) {
  const { open } = await positions(server)
  const now = Date.now() / 1000
  const late = []
  for (const { user, position: pos } of open) {
    const due = Number(pos.expected_unlock_at)
    if (now > due + cfg.overdueGraceHours * 3600) {
      late.push(`- \`${user}\`: adelanto ${usdc(pos.advance)} USDC, desbloqueo estimado ${new Date(due * 1000).toISOString().slice(0, 16)} UTC`)
    }
  }
  return late.length
    ? `${late.length} adelanto(s) siguen abiertos más de ${cfg.overdueGraceHours} h después de su desbloqueo estimado. El rendimiento real no los ha cubierto: revisar el APY del vault y si conviene repagar.\n\n${late.join('\n')}`
    : null
}

async function checkHttp(url, validate) {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(20_000), redirect: 'follow' })
    const body = await r.text()
    return validate(r, body)
  } catch (e) {
    return `\`${url}\` no respondió: ${e.message}`
  }
}

const CHECKS = {
  'sponsor-xlm': { title: 'Sponsor con poco XLM', run: () => checkXlm(cfg.sponsor, cfg.sponsorMinXlm, 'sponsor') },
  'keeper-xlm': { title: 'Keeper con poco XLM', run: () => checkXlm(cfg.keeper, cfg.keeperMinXlm, 'keeper') },
  'keeper-run': { title: 'Keeper sin correr', run: checkKeeperRun },
  contrato: { title: 'Contrato del adelanto: pausa o tesorería baja', run: (s) => checkContract(s) },
  posiciones: { title: 'Posiciones abiertas fuera de la lista', run: (s) => checkPositions(s) },
  'adelanto-vencido': { title: 'Adelantos vencidos sin liquidar', run: (s) => checkOverdue(s) },
  web: {
    title: 'www.seyf.app no responde',
    run: () => checkHttp(cfg.webUrl, (r) => (r.ok ? null : `\`${cfg.webUrl}\` respondió HTTP ${r.status}.`)),
  },
  api: {
    title: 'Seyf-API no responde',
    run: () =>
      cfg.apiUrl
        ? checkHttp(`${cfg.apiUrl}/health`, (r, body) => {
            let ok = false
            try { ok = r.ok && JSON.parse(body).ok === true } catch {}
            return ok ? null : `\`${cfg.apiUrl}/health\` respondió HTTP ${r.status}: ${body.slice(0, 200)}`
          })
        : null,
  },
}

// --- issues ------------------------------------------------------------------

async function gh(path, init = {}) {
  const r = await fetch(`https://api.github.com/repos/${cfg.repo}${path}`, {
    ...init,
    headers: { authorization: `Bearer ${cfg.token}`, accept: 'application/vnd.github+json', 'content-type': 'application/json' },
    signal: AbortSignal.timeout(20_000),
  })
  if (!r.ok && r.status !== 422) throw new Error(`GitHub ${init.method ?? 'GET'} ${path} → ${r.status}`)
  return r.status === 204 ? null : r.json()
}

const marker = (key) => `<!-- monitor:${key} -->`

async function report(results) {
  await gh('/labels', { method: 'POST', body: JSON.stringify({ name: 'alerta', color: 'd93f0b' }) })
  await gh('/labels', { method: 'POST', body: JSON.stringify({ name: 'simulacro', color: 'c5def5' }) })
  const open = await gh('/issues?labels=alerta&state=open&per_page=100')
  const byKey = new Map()
  for (const i of open) {
    const m = /<!-- monitor:([\w:-]+) -->/.exec(i.body ?? '')
    if (m) byKey.set(m[1], i)
  }
  const when = new Date().toISOString().slice(0, 16).replace('T', ' ')
  for (const { key, title, alert, simulated } of results) {
    const fullKey = simulated ? `simulacro:${key}` : key
    const issue = byKey.get(fullKey)
    if (alert) {
      const body = `${marker(fullKey)}\n${alert}\n\n_Última revisión: ${when} UTC · ${runUrl()}_\n\nPlan y qué hacer: \`docs/monitoring.md\`.`
      if (issue) await gh(`/issues/${issue.number}`, { method: 'PATCH', body: JSON.stringify({ body }) })
      else {
        const t = `${simulated ? 'Simulacro · ' : ''}⚠️ ${title}`
        const labels = simulated ? ['alerta', 'simulacro'] : ['alerta']
        const created = await gh('/issues', { method: 'POST', body: JSON.stringify({ title: t, body, labels }) })
        console.log(`  issue abierto: ${created.html_url}`)
      }
    } else if (issue && !simulated) {
      await gh(`/issues/${issue.number}/comments`, { method: 'POST', body: JSON.stringify({ body: `Resuelto: la revisión volvió a pasar (${when} UTC).` }) })
      await gh(`/issues/${issue.number}`, { method: 'PATCH', body: JSON.stringify({ state: 'closed' }) })
      console.log(`  issue cerrado: ${issue.html_url}`)
    }
  }
}

const runUrl = () =>
  process.env.GITHUB_RUN_ID ? `corrida https://github.com/${cfg.repo}/actions/runs/${process.env.GITHUB_RUN_ID}` : 'corrida local'

// --- main ----------------------------------------------------------------------

async function main() {
  if (!StrKey.isValidContract(cfg.contract)) throw new Error('NEXT_PUBLIC_STELLAR_ADVANCE_CONTRACT falta o no es un C…')
  const server = new rpc.Server(cfg.rpcUrl)
  console.log(`monitor · red=${NETWORK} · contrato=${cfg.contract} · rpc=${cfg.rpcUrl}${cfg.simulate.size ? ` · simulacro: ${[...cfg.simulate].join(',')}` : ''}`)

  const results = []
  for (const [key, c] of Object.entries(CHECKS)) {
    let alert
    try {
      alert = await c.run(server)
    } catch (e) {
      alert = `No se pudo completar la revisión: ${e.message}`
    }
    results.push({ key, title: c.title, alert })
    console.log(`${alert ? '✗' : '✓'} ${key}${alert ? ` — ${alert.split('\n')[0]}` : ''}`)
    if (cfg.simulate.has(key)) {
      results.push({ key, title: c.title, simulated: true, alert: `**Simulacro** de la alerta «${c.title}», para comprobar que el aviso llega. No es un incidente real.` })
    }
  }
  for (const k of cfg.simulate) if (!CHECKS[k]) throw new Error(`MONITOR_SIMULATE: revisión desconocida «${k}»`)

  if (cfg.report) {
    if (!cfg.token || !cfg.repo) throw new Error('MONITOR_REPORT=1 necesita GITHUB_TOKEN y GITHUB_REPOSITORY')
    await report(results)
  }
  const n = results.filter((r) => r.alert && !r.simulated).length
  console.log(`resumen: ${n} alerta(s)`)
}

main().catch((e) => {
  console.error(`monitor falló: ${e.message}`)
  process.exit(1)
})
