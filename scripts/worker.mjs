#!/usr/bin/env node
/**
 * worker — corre el keeper cada 10 minutos y el monitor cada hora en un proceso
 * propio (Railway). Los cron de GitHub Actions se retrasan horas; quedan de
 * respaldo. Guía: docs/keeper-railway.md.
 *
 * Cada tarea es un proceso hijo del mismo script que usa GitHub Actions, con
 * tiempo límite. Una falla no detiene al worker ni a la otra tarea. Cada hijo
 * recibe solo su secreto: el keeper no ve el token de GitHub y el monitor no ve
 * la llave del keeper.
 *
 * GET /health → 200 si el keeper terminó bien hace menos de
 * WORKER_KEEPER_MAX_MINUTES; 503 si no. Solo informa horas y códigos de salida.
 * GET /live   → 200 mientras el proceso viva. Es la que revisa Railway: reiniciar
 * el worker no arregla un RPC caído.
 *
 * Env, además de las de keeper.mjs y monitor.mjs:
 *   PORT (3000), WORKER_KEEPER_MINUTES (10), WORKER_MONITOR_MINUTES (60),
 *   WORKER_KEEPER_MAX_MINUTES (35), WORKER_STATE_DIR (/data)
 */

import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { fileURLToPath } from 'node:url'

const num = (k, d) => {
  const raw = (process.env[k] ?? '').trim()
  const v = raw ? Number(raw) : d
  if (!Number.isFinite(v) || v <= 0) throw new Error(`${k} debe ser un número mayor que 0`)
  return v
}
const MIN = 60_000
const keeperMaxMs = num('WORKER_KEEPER_MAX_MINUTES', 35) * MIN
const stateDir = (process.env.WORKER_STATE_DIR ?? '').trim() || '/data'
const bootedAt = Date.now()
const port = num('PORT', 3000)

const without = (...keys) => Object.fromEntries(Object.entries(process.env).filter(([k]) => !keys.includes(k)))

const tasks = {
  keeper: {
    script: 'keeper.mjs',
    everyMs: num('WORKER_KEEPER_MINUTES', 10) * MIN,
    timeoutMs: 8 * MIN,
    env: { ...without('GITHUB_TOKEN'), KEEPER_STATE_FILE: `${stateDir}/keeper.json` },
  },
  monitor: {
    script: 'monitor.mjs',
    everyMs: num('WORKER_MONITOR_MINUTES', 60) * MIN,
    timeoutMs: 8 * MIN,
    // Lista propia: así el keeper y el monitor no escriben el mismo archivo.
    env: {
      ...without('KEEPER_SECRET'),
      KEEPER_STATE_FILE: `${stateDir}/monitor.json`,
      // Revisa este keeper, no el de respaldo en GitHub Actions.
      MONITOR_WORKER_URL: `http://127.0.0.1:${port}`,
    },
  },
}
const status = Object.fromEntries(Object.keys(tasks).map((k) => [k, { lastRunAt: null, lastOkAt: null, lastExit: null }]))

const children = new Set()
let stopping = false

function run(name) {
  const t = tasks[name]
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [fileURLToPath(new URL(t.script, import.meta.url))], {
      env: t.env,
      stdio: 'inherit',
      timeout: t.timeoutMs,
    })
    children.add(child)
    let done = false
    const finish = (exit) => {
      if (done) return
      done = true
      children.delete(child)
      const now = new Date().toISOString()
      status[name].lastRunAt = now
      status[name].lastExit = exit
      if (exit === 0) status[name].lastOkAt = now
      else console.error(`worker · ${name} terminó con ${exit}`)
      resolve()
    }
    child.on('error', (e) => finish(e.code ?? 'error'))
    child.on('exit', (code, signal) => finish(code ?? signal))
  })
}

/** Repite la tarea sin encimar corridas: la siguiente espera a que termine la anterior. */
async function loop(name) {
  while (!stopping) {
    const started = Date.now()
    await run(name)
    if (stopping) return
    await new Promise((r) => setTimeout(r, Math.max(0, tasks[name].everyMs - (Date.now() - started))))
  }
}

/** Recién arrancado se da el mismo plazo antes de declararlo caído. */
const healthy = () => Date.now() - (Date.parse(status.keeper.lastOkAt ?? '') || bootedAt) <= keeperMaxMs

const server = createServer((req, res) => {
  const path = req.url?.split('?')[0]
  if (req.method === 'GET' && path === '/live') return res.writeHead(200).end('ok')
  if (req.method !== 'GET' || path !== '/health') return res.writeHead(404).end()
  const ok = healthy()
  res.writeHead(ok ? 200 : 503, { 'content-type': 'application/json', 'cache-control': 'no-store' })
  res.end(JSON.stringify({ ok, ...status }))
})
server.listen(port, () => console.log(`worker · escuchando en ${port} · estado en ${stateDir}`))

for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => {
    stopping = true
    server.close()
    // Un settle en curso alcanza a terminar; Railway mata el proceso si tarda.
    Promise.all([...children].map((c) => new Promise((r) => c.once('exit', r)))).then(() => process.exit(0))
  })
}

for (const name of Object.keys(tasks)) loop(name)
