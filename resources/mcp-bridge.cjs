/* oneroof MCP bridge.
 *
 * AI editors (Claude Desktop, Cursor, Claude Code) start this small program and
 * talk to it over stdin/stdout: one JSON message per line. It passes each
 * message to the running oneroof app over a local, key-protected connection,
 * and starts oneroof if it isn't running.
 *
 * Started as: oneroof.exe mcp-bridge.cjs <oneroof settings folder>
 * with ELECTRON_RUN_AS_NODE=1, so oneroof's own executable runs it as plain
 * Node.js (no window, nothing else to install).
 *
 * Only JSON messages are written to stdout; anything else goes to stderr.
 */
'use strict'
const http = require('http')
const fs = require('fs')
const path = require('path')
const readline = require('readline')
const { spawn } = require('child_process')

const settingsDir = process.argv[2]
const configFile = settingsDir ? path.join(settingsDir, 'mcp.json') : null
let sessionId = null
let launched = false

const log = (...a) => process.stderr.write(`[oneroof-mcp] ${a.join(' ')}\n`)
const out = (msg) => process.stdout.write(`${JSON.stringify(msg)}\n`)

function readConfig() {
  try {
    return JSON.parse(fs.readFileSync(configFile, 'utf8'))
  } catch {
    return null
  }
}

function errorFor(msg, text) {
  if (msg && msg.id !== undefined && msg.id !== null) {
    out({ jsonrpc: '2.0', id: msg.id, error: { code: -32000, message: text } })
  }
}

function post(cfg, body) {
  return new Promise((resolve, reject) => {
    const headers = {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      authorization: `Bearer ${cfg.token}`,
      'content-length': Buffer.byteLength(body)
    }
    if (sessionId) headers['mcp-session-id'] = sessionId
    const req = http.request(
      { host: '127.0.0.1', port: cfg.port, path: '/mcp', method: 'POST', headers, timeout: 10 * 60 * 1000 },
      (res) => {
        const chunks = []
        res.on('data', (c) => chunks.push(c))
        res.on('end', () =>
          resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') })
        )
      }
    )
    req.on('timeout', () => req.destroy(new Error('timed out')))
    req.on('error', reject)
    req.end(body)
  })
}

// Start oneroof itself (only from an installed copy, where this runs as oneroof.exe)
function launchOneroof() {
  if (launched) return
  launched = true
  const exe = process.execPath
  if (!/oneroof/i.test(path.basename(exe))) {
    log('oneroof is not running (development copy: start it with npm run dev)')
    return
  }
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  try {
    spawn(exe, [], { detached: true, stdio: 'ignore', env }).unref()
    log('started oneroof')
  } catch (err) {
    log('could not start oneroof:', err.message)
  }
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms))

async function forward(line) {
  let msg
  try {
    msg = JSON.parse(line)
  } catch {
    out({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Not valid JSON' } })
    return
  }
  let cfg = readConfig()
  if (!cfg) {
    errorFor(msg, 'oneroof was not found. Install oneroof and open it once.')
    return
  }
  if (!cfg.enabled) {
    errorFor(msg, 'In oneroof, open Settings and turn on "Let AI editors use oneroof".')
    return
  }
  // oneroof not running? Start it and keep trying for up to 30 seconds
  for (let attempt = 0; attempt < 60; attempt++) {
    try {
      const res = await post(cfg, line)
      const sid = res.headers['mcp-session-id']
      if (sid) sessionId = Array.isArray(sid) ? sid[0] : sid
      if (res.status === 202 || !res.text) return
      if (res.status === 401) {
        cfg = readConfig() // the key may have just been changed in Settings
        if (attempt === 0 && cfg) continue
        errorFor(msg, "oneroof didn't accept the key. Copy the setup again from oneroof's Settings.")
        return
      }
      const answer = JSON.parse(res.text)
      for (const a of Array.isArray(answer) ? answer : [answer]) out(a)
      return
    } catch (err) {
      if (err && err.code === 'ECONNREFUSED') {
        launchOneroof()
        await wait(500)
        cfg = readConfig() || cfg // it may have picked another port on start
        continue
      }
      errorFor(msg, `Couldn't reach oneroof: ${err && err.message}`)
      return
    }
  }
  errorFor(msg, "oneroof didn't start in time. Open oneroof and try again.")
}

// Handle messages one at a time, in order
let queue = Promise.resolve()
const rl = readline.createInterface({ input: process.stdin })
rl.on('line', (line) => {
  if (!line.trim()) return
  queue = queue.then(() => forward(line)).catch((err) => log('error:', err && err.message))
})
rl.on('close', () => queue.then(() => process.exit(0)))
