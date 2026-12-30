/**
 * DDeck — the computer half.
 *
 * One job the person can see: show a code that turns their phone into a remote control
 * for this computer. Everything a phone needs beyond that — the pairing handshake, the
 * session credential, the proxy to the harness, the mobile page — lives behind it.
 *
 * The pairing window is deliberately short-lived and rotates on its own. A wedged QR on
 * a screen is a credential sitting in the open; one that refreshes every few minutes is
 * a credential with a shelf life, and the person never has to press "regenerate" because
 * they were reading the instructions.
 *
 * @module dsh-remote
 */

import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto'
import { execFile, spawn } from 'node:child_process'
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { homedir, networkInterfaces } from 'node:os'
import { dirname, join } from 'node:path'
import {
  autoOrigins,
  createGatewaySupervisor,
  defaultStateDirectory,
  deriveUpstreamLoginUrl,
  openReadablePairing,
  startGateway,
  upstreamLoginUrlFromEntries,
} from './gateway.js'
import { renderQr as renderQrSvg } from './qr-bundle.js'
import { isTrustedAdminRequest } from './admin-trust.js'
import { PAIRING_TTL_MS } from './constants.js'

/** Stable Cordis plugin name; must equal the package name (see cordis.patch.yml). */
export const name = 'ddeck-remote'

/**
 * The web server hosts our routes; `connection` is kept because DSH 0.2.2 exposes the
 * launch-token URL there, while 0.3.0 publishes it through `webserver/entry-url`.
 * Without that exchange the harness answers every proxied request with 401 and the phone
 * shows `upstream_unavailable`.
 */
export const inject = ['webServer', 'connection']

/** Prefix every route of this plugin lives under. */
export const ROUTE_PREFIX = '/dsh-remote'

/**
 * Prefix of the phone-facing page.
 *
 * The split is what protects the pairing window. A gateway in front of DSH proxies to
 * it from loopback, so an address check cannot tell the person at the keyboard from a
 * phone that is already paired — both arrive from 127.0.0.1. The split therefore has to
 * be by *path*: the phone loads `${MOBILE_PREFIX}`, and the gateway refuses the whole of
 * `${ROUTE_PREFIX}` for proxied traffic. Without that refusal a paired phone could open
 * the pairing page and add itself a companion, which is the one escalation this whole
 * scheme exists to prevent.
 */
export const MOBILE_PREFIX = '/m'

/** How long a pairing window stays valid. */
const WINDOW_MS = PAIRING_TTL_MS

/**
 * How long to wait for the upstream launch URL before warning.
 *
 * DSH 0.3.0 publishes it after loader settlement, which is normally within a couple of
 * seconds; DSH 0.2.2 supplies it synchronously. A missing URL is not fatal — the gateway
 * still starts and the pairing page still works — so this only produces a diagnostic.
 */
const LOGIN_URL_WAIT_MS = 15_000

/** Give WebApp's own entry-URL announcement a moment before asking for entries. */
const LOGIN_URL_GRACE_MS = 50

/**
 * Backoff for on-demand collection attempts.
 *
 * The event can fire before this plugin listens (a plugin enabled after WebApp), Token can
 * register after the loader settles, and WebApp can skip emitting entirely when it prints
 * and opens no URL. Retrying at increasing intervals covers all three before the warning.
 */
const LOGIN_URL_RETRY_DELAYS_MS = [250, 750, 1750, 4000, 6500]

/** Версия плагина из единственного источника — plugin/package.json. */
const PLUGIN_VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version

/**
 * Where the plugin keeps its own small state.
 *
 * Not the gateway's state directory: this file holds the instance identity and the
 * secret that derives pairing codes, and it belongs to the plugin that owns it.
 *
 * @returns {string} absolute path to the state file.
 */
function statePath() {
  return join(homedir(), '.dsh', 'dsh-remote', 'state.json')
}

/** File with the password that unlocks pairing from an already paired phone. */
function mobilePinPath() {
  return join(homedir(), '.dsh', 'dsh-remote', 'mobile-pin.json')
}

/**
 * Read the stored phone-pairing password record.
 *
 * The password is never stored in clear text: only a random salt and a scrypt
 * hash. Missing or unreadable file means the feature is not configured.
 *
 * @returns {Promise<{salt: string, hash: string} | undefined>}
 */
async function readMobilePin() {
  try {
    const parsed = JSON.parse(await readFile(mobilePinPath(), 'utf8'))
    if (typeof parsed.salt !== 'string' || typeof parsed.hash !== 'string') return undefined
    return { salt: parsed.salt, hash: parsed.hash }
  } catch {
    return undefined
  }
}

/**
 * Compare a typed password with the stored scrypt record.
 *
 * @param {string} password typed password.
 * @param {{salt: string, hash: string}} record stored salt/hash.
 * @returns {boolean} true when the password matches.
 */
function verifyMobilePin(password, record) {
  const candidate = scryptSync(password, Buffer.from(record.salt, 'hex'), 32)
  const expected = Buffer.from(record.hash, 'hex')
  return candidate.length === expected.length && timingSafeEqual(candidate, expected)
}

/**
 * Load or create the persistent identity.
 *
 * The instance id names this installation in a QR payload, and the secret turns a
 * pairing token into a six-digit code. Both survive restarts: a phone that scanned a
 * code must keep recognising the same computer, and a code shown a minute ago must
 * still verify after a plugin reload.
 *
 * @returns {Promise<{ instanceId: string, secret: string, devices: object[] }>}
 */
async function loadState() {
  const file = statePath()
  try {
    const parsed = JSON.parse(await readFile(file, 'utf8'))
    if (typeof parsed.instanceId === 'string' && typeof parsed.secret === 'string') {
      return { devices: [], ...parsed }
    }
  } catch {
    // First run, or a file we cannot read: a fresh identity is the safe answer.
  }
  const fresh = {
    instanceId: randomBytes(16).toString('hex'),
    secret: randomBytes(32).toString('hex'),
    devices: [],
  }
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, `${JSON.stringify(fresh, null, 2)}\n`, { mode: 0o600 })
  return fresh
}

/**
 * Derive the six-digit code for a pairing token.
 *
 * The code is not a second secret: it is the same window in a form a person can read
 * aloud or type when the camera will not cooperate. Digits only, no letters — the
 * alphabet question disappears, and there is nothing for a reader to confuse.
 *
 * @param {string} secret - per-installation secret.
 * @param {string} token - pairing token of the open window.
 * @returns {string} six digits, zero-padded.
 */
function newCode() {
  // Independent of the QR ticket on purpose: the ticket rotates every minute or so, and
  // a code that changed with it could never be typed from a screenshot. Six digits from
  // the whole range, zero-padded, so `000042` is a valid code.
  return String(randomBytes(4).readUInt32BE(0) % 1_000_000).padStart(6, '0')
}

/**
 * The live pairing window, if one is open.
 *
 * Held in memory on purpose: closing the plugin, restarting DSH or a crash must not
 * leave a usable credential behind, and a window is cheap to open again.
 */
class PairingWindow {
  constructor() {
    /** @type {{ token: string, code: string, expiresAt: number, attempts: number } | undefined} */
    this.current = undefined
  }

  /**
   * Return the open window, opening a fresh one when the old one has expired.
   *
   * @returns {{ token: string, code: string, expiresAt: number }}
   */
  open() {
    const now = Date.now()
    if (this.current !== undefined && this.current.expiresAt > now) {
      return this.current
    }
    // 24 bytes of entropy: a token that cannot be guessed from a photograph of the
    // screen next to it, and short enough for a compact QR.
    const token = randomBytes(24).toString('base64url')
    this.current = { token, code: newCode(), expiresAt: now + WINDOW_MS }
    return this.current
  }

}

/**
 * Render the phone's entry page.
 *
 * Two languages are served from one document: the page picks by `Accept-Language` and
 * carries a switch, because the person holding the phone decides which language they
 * read, and a product that guesses once and never asks gets it wrong for someone.
 *
 * @param {'ru' | 'en'} language
 * @param {{ pairing: { code: string }, qrSvg: string }} view
 * @returns {string} complete HTML document.
 */
function entryPage(language, view) {
  const ru = language === 'ru'
  const text = {
    heading: ru ? 'Подключение телефона' : 'Connect your phone',
    lead: ru
      ? 'Откройте приложение DDeck и наведите камеру на код.'
      : 'Open the DDeck app and point its camera at the code.',
    or: ru ? 'или введите код на телефоне' : 'or type this code on the phone',
    where: ru ? 'телефон подключится к' : 'the phone will connect to',
    alsoReachable: ru ? 'также доступен по' : 'also reachable at',
    status: ru ? 'Плагин работает' : 'Plugin running',
    noGateway: ru
      ? 'Шлюз не запустился — телефон не подключится. Подробности в журнале DSH.'
      : 'The gateway did not start — the phone cannot connect. See the DSH log.',
    connected: ru ? 'Телефон подключён' : 'Phone connected',
    connectedLead: ru ? 'Этот компьютер открыт для перечисленных устройств.' : 'This computer is open to the devices listed below.',
    revoke: ru ? 'Отключить' : 'Disconnect',
    pairAnother: ru ? 'Подключить ещё один телефон' : 'Connect another phone',
    advanced: ru ? 'Дополнительно' : 'Advanced',
    switchLabel: ru ? 'English' : 'Русский',
  }
  const switchHref = `${ROUTE_PREFIX}?lang=${ru ? 'en' : 'ru'}`
  const paired = view.devices.length > 0
  const deviceWord = (count) => {
    if (!ru) return count === 1 ? 'device' : 'devices'
    const mod10 = count % 10
    const mod100 = count % 100
    if (mod10 === 1 && mod100 !== 11) return 'устройство'
    if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return 'устройства'
    return 'устройств'
  }
  const when = (time) => {
    const locale = ru ? 'ru-RU' : 'en-GB'
    return new Date(time).toLocaleString(locale, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
  }
  const advanced = [
    [ru ? 'Адрес' : 'Address', view.origin],
    [ru ? 'Отпечаток' : 'Fingerprint', String(view.instanceId).slice(0, 16) + '…'],
    [ru ? 'Шлюз' : 'Gateway', view.gateway ? (ru ? 'работает' : 'running') : (ru ? 'не запущен' : 'not running')],
  ]

  return `<!doctype html>
<html lang="${language}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>DDeck</title>
<style>
  :root {
    color-scheme: dark;
    --bg: #12151c; --fg: #e6e8eb; --muted: #a8adb7; --line: #2a2f3a; --ok: #4caf7d;
  }
  * { box-sizing: border-box }
  /* Сетка с одной колонкой фиксированной ширины: без этого колонка тянется по самому
   * широкому содержимому, и в узком окне список устройств уводил всю страницу вправо —
   * заголовок и адрес обрезались.
   */
  body { margin: 0; min-height: 100vh; display: grid; grid-template-columns: minmax(0, 1fr);
    place-items: center; padding: 0 1.5rem;
    background: var(--bg); color: var(--fg);
    font: 16px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif }
  main { width: 100%; max-width: 26rem; min-width: 0; text-align: center; padding: 2rem 0 }
  h1 { font-size: 1.375rem; font-weight: 600; margin: 0 0 .5rem }
  p.lead { margin: 0 0 1.75rem; color: var(--muted) }
  .qr { display: inline-block; padding: .75rem; border-radius: 1rem; background: #fff; line-height: 0 }
  .qr svg { width: 15rem; height: 15rem; display: block }
  .code-label { margin: 1.5rem 0 .375rem; font-size: .8125rem; letter-spacing: .04em;
    text-transform: uppercase; color: var(--muted) }
  .code { font: 600 2rem/1.1 ui-monospace, SFMono-Regular, Menlo, monospace;
    letter-spacing: .28em; padding-left: .28em }
  .where { margin: 1.5rem 0 0; font-size: .8125rem; color: var(--muted) }
  .where code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; color: var(--fg) }
  .status { margin-top: 1rem; display: inline-flex; gap: .5rem; align-items: center;
    padding: .4375rem .875rem; border: 1px solid var(--line); border-radius: 999px;
    font-size: .8125rem; color: #8fbf9f }
  .dot { width: .5rem; height: .5rem; border-radius: 50%; background: var(--ok) }
  .bad { color: #e0a3a3; border-color: #4a2f2f }
  .bad .dot { background: #d9534f }
  footer { margin-top: 2rem }
  a { color: var(--muted) }
  .devices { list-style: none; margin: 0 0 .5rem; padding: 0; text-align: left;
    border: 1px solid var(--line); border-radius: .875rem; overflow: hidden }
  .devices li { display: flex; flex-wrap: wrap; align-items: center; gap: .5rem .75rem; padding: .75rem 1rem }
  .devices .name { overflow-wrap: anywhere }
  .devices li + li { border-top: 1px solid var(--line) }
  .devices .name { flex: 1 1 auto; font-weight: 500 }
  .devices .meta { color: var(--muted); font-size: .8125rem }
  .devices .revoke { border: 1px solid var(--line); border-radius: .5rem; background: transparent;
    color: #e0a3a3; padding: .375rem .625rem; font: inherit; font-size: .8125rem; cursor: pointer;
    /* 44 px — тот же минимум, что и в мобильном слое: палец не должен прицеливаться. */
    min-height: 2.75rem }
  .count { color: var(--muted); font-size: .8125rem; margin: 0 0 1.5rem }
  details { margin-top: 1.5rem; text-align: left }
  details > summary { cursor: pointer; color: var(--muted); font-size: .875rem;
    list-style: none; display: flex; align-items: center; gap: .375rem; min-height: 2.75rem }
  details > summary::-webkit-details-marker { display: none }
  details > summary::after { content: '›'; transform: rotate(90deg); transition: transform .15s ease }
  details[open] > summary::after { transform: rotate(-90deg) }
  .pair-more > summary { justify-content: center }
  .pair-more .qr { margin-top: .5rem }
  .advanced dl { margin: .5rem 0 0; display: grid; grid-template-columns: auto 1fr; gap: .375rem .75rem }
  .advanced dt { color: var(--muted); font-size: .8125rem }
  .advanced dd { margin: 0; font-size: .8125rem; overflow-wrap: anywhere }
</style>
</head>
<body>
<main>
  <h1>${paired ? text.connected : text.heading}</h1>
  <p class="lead">${paired ? text.connectedLead : text.lead}</p>
  ${paired
    ? `<ul class="devices">${view.devices.map((device) => `<li><span class="name">${escapeHtml(device.label)}</span><span class="meta">${when(device.lastSeenAt)}</span><button type="button" class="revoke" data-id="${escapeHtml(device.id)}">${text.revoke}</button></li>`).join('')}</ul>
       <p class="count">${view.devices.length} ${deviceWord(view.devices.length)}</p>
       <details class="pair-more"><summary>${text.pairAnother}</summary><div class="qr" id="qr">${view.qrSvg}</div><p class="code-label">${text.or}</p><div class="code" id="code">${view.pairing.code}</div></details>`
    : `<div class="qr" id="qr">${view.qrSvg}</div>
       <p class="code-label">${text.or}</p>
       <div class="code" id="code">${view.pairing.code}</div>`}
  <p class="where">${text.where} <code>${view.origin}</code></p>
  ${view.altOrigins && view.altOrigins.length > 0
    ? `<p class="where alt">${text.alsoReachable} ${view.altOrigins.map((origin) => `<code>${escapeHtml(origin)}</code>`).join(', ')}</p>`
    : ''}
  <div class="status${view.gateway ? '' : ' bad'}"><span class="dot"></span>${view.gateway ? text.status : text.noGateway}</div>
  <details class="advanced">
    <summary>${text.advanced}</summary>
    <dl>${advanced.map(([key, value]) => `<dt>${key}</dt><dd><code>${escapeHtml(String(value))}</code></dd>`).join('')}</dl>
  </details>
  <footer><a href="${switchHref}" rel="alternate" hreflang="${ru ? 'en' : 'ru'}">${text.switchLabel}</a></footer>
</main>
<script>
// The window rotates on its own; the page follows it instead of showing a dead code.
// A person reading the instructions should never come back to "code expired" and have
// to press something to continue.
(function () {
  var qr = document.getElementById('qr')
  var code = document.getElementById('code')
  var shown = code ? code.textContent.trim() : ''
  function refresh() {
    fetch('${ROUTE_PREFIX}/pairing', { cache: 'no-store' })
      .then(function (response) { return response.ok ? response.json() : null })
      .then(function (next) {
        if (!next || !next.code || next.code === shown) return
        shown = next.code
        code.textContent = next.code
        if (next.qrSvg) qr.innerHTML = next.qrSvg
      })
      .catch(function () { /* offline: keep what is on screen */ })
  }
  document.addEventListener('click', function (event) {
    var button = event.target && event.target.closest ? event.target.closest('.revoke') : null
    if (!button) return
    button.disabled = true
    fetch('${ROUTE_PREFIX}/revoke', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ deviceId: button.getAttribute('data-id') }),
    }).then(function () { location.reload() }).catch(function () { button.disabled = false })
  })
  setInterval(refresh, 2000)
  document.addEventListener('visibilitychange', function () {
    if (!document.hidden) refresh()
  })
}())
</script>
</body>
</html>`
}

/**
 * Origins the phone may dial, from the environment or the network probe.
 *
 * `DSH_REMOTE_ORIGINS` (comma-separated) wins over `DSH_REMOTE_ORIGIN`; without either
 * the gateway auto-detects a Tailscale address (works from any network) and adds the
 * LAN address second (fast at home). The first origin is primary and lands in the QR.
 *
 * @param {number} port - gateway port.
 * @returns {string[]} origins in priority order; empty when nothing is known yet.
 */
function configuredOrigins(port) {
  const multiple = process.env.DSH_REMOTE_ORIGINS
  if (typeof multiple === 'string' && multiple.trim() !== '') {
    return multiple.split(',').map((value) => value.trim()).filter(Boolean)
  }
  const single = process.env.DSH_REMOTE_ORIGIN
  if (typeof single === 'string' && single.trim() !== '') return [single.trim()]
  // «Свой сервер»: установщик кладёт публичный origin в state-каталог. Это
  // переживает перезапуск DSH и не требует правки launchctl/окружения.
  const fromFile = readOriginsFile()
  if (fromFile.length > 0) return fromFile
  return autoOrigins(port)
}

/**
 * Origins, сохранённые установщиком своего сервера.
 *
 * @returns {string[]} origins или пустой массив.
 */
function readOriginsFile() {
  const file = join(homedir(), '.dsh', 'dsh-remote', 'origins.json')
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    const values = Array.isArray(parsed?.origins) ? parsed.origins : []
    return values
      .filter((value) => typeof value === 'string' && /^https?:\/\//u.test(value))
      .map((value) => value.trim())
  } catch {
    return []
  }
}

/** SSH-хосты из ~/.ssh/config: alias -> HostName. */
function readSshEntries() {
  const file = join(homedir(), '.ssh', 'config')
  try {
    const text = readFileSync(file, 'utf8')
    const hosts = new Map()
    let aliases = []
    for (const line of text.split('\n')) {
      const host = /^\s*Host\s+(.+)$/iu.exec(line)
      if (host !== null) {
        aliases = host[1].trim().split(/\s+/u)
          .filter((value) => value !== '' && !value.startsWith('!') && !/[*?]/u.test(value))
        for (const alias of aliases) if (!hosts.has(alias)) hosts.set(alias, alias)
        continue
      }
      const hostName = /^\s*HostName\s+(.+)$/iu.exec(line)
      if (hostName !== null) {
        for (const alias of aliases) hosts.set(alias, hostName[1].trim())
      }
    }
    return [...hosts].map(([alias, host]) => ({ alias, host })).slice(0, 30)
  } catch {
    return []
  }
}

/** Публичный хост для введённого адреса или SSH-alias. */
function deriveServerAddress(input) {
  const value = input.trim()
  const entry = readSshEntries().find((item) => item.alias === value)
  if (entry !== undefined) return { sshHost: entry.alias, origin: `https://${entry.host}:3449` }
  if (/^https:\/\//iu.test(value)) {
    try {
      const url = new URL(value)
      return { sshHost: url.hostname, origin: value.replace(/\/$/u, '') }
    } catch {
      return undefined
    }
  }
  if (value.includes('://') || /[/?#\s]/u.test(value)) return undefined
  if (value.includes('@')) {
    const host = value.split('@').pop() ?? ''
    return { sshHost: value, origin: `https://${host}:3449` }
  }
  return { sshHost: value.split(':')[0], origin: `https://${value.includes(':') ? value : `${value}:3449`}` }
}

/** Запущен ли LaunchAgent туннеля (если ставился setup.sh). */
function tunnelRunning() {
  return new Promise((resolve) => {
    if (process.platform === 'darwin') {
      execFile('launchctl', ['print', `gui/${String(process.getuid())}/app.ddeck.relay`], { timeout: 2000 }, (error) => resolve(error === null))
      return
    }
    // Linux/Windows: setup.sh запускает туннель через nohup и пишет pid.
    // LaunchAgent есть только на macOS; здесь проверяем живой pid.
    const pidFile = join(homedir(), '.dsh', 'dsh-remote', 'relay-tunnel.pid')
    readFile(pidFile, 'utf8').then((text) => {
      const pid = Number.parseInt(text.trim(), 10)
      if (!Number.isInteger(pid) || pid <= 0) { resolve(false); return }
      try { process.kill(pid, 0); resolve(true) } catch { resolve(false) }
    }).catch(() => resolve(false))
  })
}

/**
 * Find an address the phone can actually reach when the gateway could not start.
 *
 * This is the degraded pairing page (no TLS listener): it needs a plain HTTP origin and
 * only runs when the gateway failed. In the normal path `configuredOrigins` is what the
 * QR carries.
 *
 * @param {number} port - port this DSH instance listens on.
 * @returns {string | undefined} origin such as `http://192.168.1.10:3449`, or undefined.
 */
function reachableOrigin(port) {
  const configured = configuredOrigins(port)[0]
  if (configured !== undefined) return configured
  const candidates = []
  for (const [name, addresses] of Object.entries(networkInterfaces())) {
    if (name === 'lo0' || name.startsWith('utun') || name.startsWith('bridge')) continue
    for (const address of addresses ?? []) {
      if (address.family !== 'IPv4' || address.internal) continue
      const [a, b] = address.address.split('.').map(Number)
      const isPrivate = a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
      if (isPrivate) candidates.push(address.address)
    }
  }
  return candidates.length > 0 ? `http://${candidates[0]}:${String(port)}` : undefined
}

/**
 * Список сессий с компьютера.
 *
 * Читаем кэш проекций DSH: у каждой сессии там есть `record.identity.cwd` (рабочая
 * область) и `record.rows.title.val` (заголовок). Разбирать журналы сессий не нужно —
 * кэш уже содержит то, что показывает настольное приложение.
 *
 * @returns {Promise<Array<{ id: string, title: string, workspace: string, createdAt: number }>>}
 */
async function readSessions() {
  const root = join(homedir(), '.dsh', 'storages', 'session_projcache', 'sessions')
  let names
  try {
    names = await readdir(root)
  } catch {
    return []
  }
  const sessions = []
  for (const name of names) {
    if (!name.endsWith('.json')) continue
    try {
      const parsed = JSON.parse(await readFile(join(root, name), 'utf8'))
      const record = parsed?.record
      const identity = record?.identity
      const title = record?.rows?.title?.val
      if (typeof identity?.cwd !== 'string') continue
      sessions.push({
        id: name.replace(/\.json$/u, ''),
        title: typeof title === 'string' && title.trim() !== '' ? title.trim() : 'Без названия',
        workspace: identity.cwd,
        createdAt: typeof identity.createdAt === 'number' ? identity.createdAt : 0,
      })
    } catch {
      // Битый или недописанный файл кэша — пропускаем, а не роняем список.
    }
  }
  // Сначала названные, потом свежие безымянные.
  //
  // Раньше брались просто 40 самых новых файлов кэша — и в списке оказывались одни
  // пустые заготовки (title = null), а настоящие сессии с названиями не попадали вовсе:
  // в кэше их 269, названия есть у старых.
  const named = sessions.filter((session) => session.title !== 'Без названия')
  const blank = sessions.filter((session) => session.title === 'Без названия')
  named.sort((a, b) => b.createdAt - a.createdAt)
  blank.sort((a, b) => b.createdAt - a.createdAt)
  return [...named.slice(0, 30), ...blank.slice(0, 6)]
}

/**
 * Choose the language for a request.
 *
 * An explicit `?lang=` wins — it is the switch being used. Otherwise the first
 * `Accept-Language` entry decides, and anything that is not Russian gets English:
 * a wrong guess is recoverable with one tap, a missing page is not.
 *
 * @param {URL} url
 * @param {string} headerValue
 * @returns {'ru' | 'en'}
 */
/**
 * Escape a value for HTML.
 *
 * Device labels are chosen by the person and come back from the phone, and the page
 * prints them. An unescaped label is a scripting hole with a friendly face.
 *
 * @param {string} value
 * @returns {string}
 */
function escapeHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

function pickLanguage(url, headerValue) {
  const chosen = url.searchParams.get('lang')
  if (chosen === 'ru' || chosen === 'en') return chosen
  return /^\s*ru\b/i.test(headerValue) ? 'ru' : 'en'
}

/**
 * Render the QR for a pairing payload.
 *
 * @param {string} payload - what the phone will read.
 * @returns {Promise<string>} inline SVG, or an empty string when rendering fails.
 */
async function renderQr(payload) {
  try {
    return renderQrSvg(payload, { margin: 1, errorCorrectionLevel: 'M' })
  } catch {
    // The code below the QR is the fallback; a failed render must not break the page.
    return ''
  }
}

/**
 * Build the pairing payload the phone reads.
 *
 * One object, versioned, carrying everything the app needs: where the computer is and
 * which window is open. No separate fields for the person to copy.
 *
 * @param {string} origin - origin the phone should use.
 * @param {string} instanceId
 * @param {string} token
 * @returns {string} URI for the QR.
 */
function pairingUri(origin, instanceId, token, expiresAt) {
  const url = new URL('dshremote://pair')
  url.searchParams.set('v', '1')
  url.searchParams.set('u', origin)
  url.searchParams.set('i', instanceId)
  url.searchParams.set('t', token)
  // A hint, not a rule: the phone can reject an old code before spending a request,
  // and the server still checks the window itself because a phone's clock is not a
  // trustworthy authority.
  url.searchParams.set('e', String(Math.floor(expiresAt / 1000)))
  return url.toString()
}


/**
 * Activate the plugin.
 *
 * @param {import('@deepseek-ai/cordis').Context} ctx - Cordis context provided by DSH.
 */
export function apply(ctx) {
  const logger = ctx.logger('dsh-remote')
  const pairing = new PairingWindow()
  const statePromise = loadState()
  /** Recent password attempts for the phone-to-phone pairing route. */
  const mobilePairAttempts = new Map()

  /** Started gateway, or undefined while it is still coming up or after a failure. */
  let gateway
  /** Перезапуск шлюза после смены публичного origin; назначается effect-ом ниже. */
  let restartGateway

  /**
   * Devices that may right now open this computer.
   *
   * Revoked and expired entries are dropped: a list that shows dead entries teaches the
   * person to ignore it.
   */
  const pairedDevices = () => {
    if (gateway === undefined) return []
    const now = Date.now()
    return gateway.gateway.access.listDevices()
      .filter((device) => device.revokedAt === undefined && device.expiresAt > now)
      .sort((a, b) => b.lastSeenAt - a.lastSeenAt)
      .map((device) => ({
        id: device.id,
        label: device.label,
        lastSeenAt: device.lastSeenAt,
        expiresAt: device.expiresAt,
      }))
  }

  /** Read a small JSON body without trusting its size. */
  const readBody = async (request) => {
    const chunks = []
    let bytes = 0
    for await (const chunk of request) {
      bytes += chunk.length
      if (bytes > 8 * 1024) throw new Error('body too large')
      chunks.push(chunk)
    }
    if (bytes === 0) return {}
    try {
      const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      return parsed !== null && typeof parsed === 'object' ? parsed : {}
    } catch {
      return {}
    }
  }

  /**
   * The pairing window the page currently shows.
   *
   * The page polls every two seconds; opening a fresh window on every poll rotated the
   * six-digit code out from under the person reading it and made the QR unreliable.
   * One window is reused until it is close to expiry or the paired-device count
   * changes (which means it was just consumed).
   */
  let shownPairing

  /**
   * What the page shows right now: a code and the QR that carries it.
   *
   * The gateway is asked first because only it can pair a phone — its window is the one
   * `native-pair` accepts. Without a gateway the page falls back to a local window and
   * says so, which is more useful than an empty screen: the person learns that pairing
   * is unavailable instead of pointing a camera at nothing.
   */
  const currentPairing = async (state, options = {}) => {
    // Явный запрос «новый код»: инвалидируем кэш и открываем новое окно, иначе
    // панель «Обновить» показывала тот же QR до пяти минут.
    if (options.refresh === true) shownPairing = undefined
    // Устройства отдаём вместе с кодом: панель на телефоне показывает список подключённых
    // рядом с QR. Раньше их здесь не было, и панель всегда писала «Пока ни одного
    // устройства», хотя телефон уже был подключён (в /status он есть).
    const devices = pairedDevices()
    if (gateway !== undefined) {
      const now = Date.now()
      const stale = shownPairing === undefined
        || shownPairing.gateway !== gateway
        || shownPairing.expiresAt - now <= 5_000
        || shownPairing.deviceCount !== devices.length
        || gateway.gateway.access.hasPairingWindow?.() === false
      if (stale) {
        const opened = await openReadablePairing(gateway, PAIRING_TTL_MS)
        shownPairing = {
          gateway,
          code: opened.code,
          expiresAt: opened.expiresAt,
          pairUrl: opened.pairUrl,
          deviceCount: devices.length,
        }
      }
      return {
        code: shownPairing.code,
        expiresAt: shownPairing.expiresAt,
        pairUri: shownPairing.pairUrl,
        origin: gateway.origin,
        origins: gateway.origins,
        gateway: true,
        // CA fingerprint from the invitation; the app pins it instead of trusting the
        // first certificate it sees (TOFU) when it pairs from a link or an intent.
        instance: gateway.config.instanceId,
        devices,
      }
    }
    const window = pairing.open()
    const origin = reachableOrigin(ctx.webServer.port) ?? `http://127.0.0.1:${String(ctx.webServer.port)}`
    return {
      code: window.code,
      expiresAt: window.expiresAt,
      pairUri: pairingUri(origin, state.instanceId, window.token, window.expiresAt),
      origin,
      origins: [origin],
      gateway: false,
      instance: state.instanceId,
      devices,
    }
  }

  /**
   * Origin the phone should use: the address the person reached DSH on.
   *
   * Behind a proxy the scheme comes from `x-forwarded-proto`; otherwise the Host the
   * request arrived with is the truth, because that is the address the phone will use
   * too.
   */
  const originOf = (request) => {
    const host = request.headers.host
    const forwarded = request.headers['x-forwarded-proto']
    const scheme = typeof forwarded === 'string' && forwarded.startsWith('https') ? 'https' : 'http'
    return typeof host === 'string' && host !== '' ? `${scheme}://${host}` : `http://127.0.0.1:${ctx.webServer.port}`
  }

  // `ctx.effect` owns the registration: DSH may disable or reload the plugin at any
  // time, and the routes have to disappear with it rather than answering from a dead
  // plugin.
  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: ROUTE_PREFIX,
    handler: async (request, response) => {
      const state = await statePromise
      const url = new URL(request.url ?? '/', 'http://localhost')

      // Сопряжение второго телефона с уже подключённого телефона.
      //
      // Это не админ-маршрут: его вызывает мобильная страница. Доступ закрыт
      // паролем, который задаёт владелец на компьютере; без настроенного пароля
      // маршрут отвечает 403 и окно сопряжения не открывает.
      if (url.pathname === `${ROUTE_PREFIX}/mobile-pair` && request.method === 'GET') {
        response.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        response.end(JSON.stringify({ available: true, pinSet: (await readMobilePin()) !== undefined }))
        return
      }

      if (url.pathname === `${ROUTE_PREFIX}/mobile-pair` && request.method === 'POST') {
        if (mobilePairAttempts.size > 512) mobilePairAttempts.clear()
        const clientKey = String(request.socket?.remoteAddress ?? 'unknown')
        const attempts = mobilePairAttempts.get(clientKey) ?? { at: 0, count: 0 }
        if (Date.now() - attempts.at > 5 * 60_000) { attempts.at = Date.now(); attempts.count = 0 }
        attempts.count += 1
        mobilePairAttempts.set(clientKey, attempts)
        const pin = await readMobilePin()
        const body = await readBody(request)
        const password = typeof body.password === 'string' ? body.password : ''
        if (pin === undefined) {
          response.writeHead(403, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
          response.end(JSON.stringify({ error: 'pin_not_set' }))
          return
        }
        if (attempts.count > 8 || password.length === 0 || password.length > 128 || !verifyMobilePin(password, pin)) {
          response.writeHead(403, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
          response.end(JSON.stringify({ error: 'invalid_password' }))
          return
        }
        try {
          const current = await currentPairing(state, { refresh: true })
          const qrSvg = await renderQrSvg(current.pairUri)
          response.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
          response.end(JSON.stringify({ ok: true, code: current.code, expiresAt: current.expiresAt, pairUri: current.pairUri, qrSvg, origin: current.origin, instance: current.instance }))
        } catch (error) {
          response.writeHead(500, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
          response.end(JSON.stringify({ error: 'pairing_failed', message: error instanceof Error ? error.message : String(error) }))
        }
        return
      }

      if (!isTrustedAdminRequest(request)) {
        // No QR, no code, no hint of one: this address is for the person at the machine.
        response.writeHead(403, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' })
        response.end('dsh-remote: open this page on the computer itself\n')
        return
      }

      if (url.pathname === `${ROUTE_PREFIX}/mobile-pin`) {
        if (request.method === 'POST') {
          const body = await readBody(request)
          const password = typeof body.password === 'string' ? body.password : ''
          if (password.length < 6 || password.length > 64) {
            response.writeHead(400, { 'content-type': 'application/json; charset=utf-8' })
            response.end(JSON.stringify({ error: 'invalid_password', message: 'пароль должен быть от 6 до 64 символов' }))
            return
          }
          const salt = randomBytes(16).toString('hex')
          const hash = scryptSync(password, Buffer.from(salt, 'hex'), 32).toString('hex')
          await writeFile(mobilePinPath(), `${JSON.stringify({ salt, hash }, null, 2)}\n`, { mode: 0o600 })
          response.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
          response.end(JSON.stringify({ set: true }))
          return
        }
        response.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        response.end(JSON.stringify({ set: (await readMobilePin()) !== undefined }))
        return
      }

      if (url.pathname === `${ROUTE_PREFIX}/pairing`) {
        let current
        try {
          // «Новый код» — только POST: GET-ротация позволяет чужой странице
          // вращать окно сопряжения через CSRF/DNS-rebinding.
          const method = (request.method ?? 'GET').toUpperCase()
          current = await currentPairing(state, { refresh: method === 'POST' })
        } catch (error) {
          // A failure here is the difference between a working phone and a blank screen;
          // say what happened instead of letting the server answer 400 with no body.
          response.writeHead(500, { 'content-type': 'application/json; charset=utf-8' })
          response.end(JSON.stringify({ error: 'pairing_failed', message: error instanceof Error ? error.message : String(error) }))
          return
        }
        const qrSvg = await renderQr(current.pairUri)
        response.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        // The URI travels with the image on purpose: the app can be handed either one,
        // and a test can assert what the QR holds without decoding a picture.
        response.end(JSON.stringify({ ...current, qrSvg }))
        return
      }

      if (url.pathname === `${ROUTE_PREFIX}/sessions`) {
        // Свой список сессий: настольный клиент на нашей странице переходы не выполняет,
        // поэтому список и открытие делаем сами. Заголовки берём из кэша проекций DSH —
        // это те же данные, что видит приложение на компьютере.
        response.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        response.end(JSON.stringify({ sessions: await readSessions() }))
        return
      }

      if (url.pathname === `${ROUTE_PREFIX}/devices`) {
        // Только список сопряжённых устройств: инструменты гигиены не должны
        // открывать новое окно сопряжения ради чтения списка.
        response.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        response.end(JSON.stringify({ devices: pairedDevices() }))
        return
      }

      if (url.pathname === `${ROUTE_PREFIX}/status`) {
        response.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        response.end(JSON.stringify({
          plugin: 'dsh-remote',
          version: PLUGIN_VERSION,
          instanceId: gateway?.config.instanceId ?? state.instanceId,
          origin: gateway?.origin,
          gateway: gateway !== undefined,
          // Four is what fits above the fold on a laptop panel without pushing the QR out
        // of sight; the count line still says how many there are in total.
        devices: pairedDevices().slice(0, 4),
        }))
        return
      }

      // Disconnecting a phone is an ordinary action, not a corner case: phones get lost,
      // sold and replaced, and the person needs a way to take access away.
      if (url.pathname === `${ROUTE_PREFIX}/revoke` && request.method === 'POST') {
        const body = await readBody(request)
        const deviceId = typeof body.deviceId === 'string' ? body.deviceId : ''
        if (gateway === undefined || !/^[a-f\d]{32}$/u.test(deviceId)) {
          response.writeHead(400, { 'content-type': 'application/json; charset=utf-8' })
          response.end(JSON.stringify({ error: 'invalid_request' }))
          return
        }
        const removed = await gateway.gateway.access.revokeDevice(deviceId)
        response.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        response.end(JSON.stringify({ removed }))
        return
      }

      if (url.pathname === `${ROUTE_PREFIX}/server` && (request.method ?? 'GET').toUpperCase() === 'GET') {
        response.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        response.end(JSON.stringify({
          origin: gateway?.origin,
          origins: gateway?.origins ?? [],
          sshHosts: readSshEntries(),
          tunnel: await tunnelRunning(),
        }))
        return
      }

      if (url.pathname === `${ROUTE_PREFIX}/server` && request.method === 'POST') {
        const body = await readBody(request)
        const address = typeof body.address === 'string' ? body.address.trim() : ''
        const suppliedOrigin = typeof body.origin === 'string' ? body.origin.trim().replace(/\/$/u, '') : ''
        let suppliedSsh = typeof body.sshHost === 'string' ? body.sshHost.trim() : ''
        let origin = suppliedOrigin
        if (origin === '' && address !== '') {
          const derived = deriveServerAddress(address)
          if (derived === undefined) {
            response.writeHead(400, { 'content-type': 'application/json; charset=utf-8' })
            response.end(JSON.stringify({ error: 'invalid_address', message: 'укажите hostname, SSH-alias, user@host или https://host:port' }))
            return
          }
          origin = derived.origin
          suppliedSsh = suppliedSsh || derived.sshHost
        }
        let parsed
        try {
          parsed = new URL(origin)
        } catch {
          parsed = undefined
        }
        if (parsed === undefined || parsed.protocol !== 'https:' || parsed.pathname !== '/' || parsed.search !== '' || parsed.username !== '' || parsed.password !== '') {
          response.writeHead(400, { 'content-type': 'application/json; charset=utf-8' })
          response.end(JSON.stringify({ error: 'invalid_origin', message: 'origin must be https://host[:port] without path' }))
          return
        }
        if (suppliedSsh !== '' && (!/^[\w.@:-]+$/u.test(suppliedSsh) || suppliedSsh.startsWith('-'))) {
          response.writeHead(400, { 'content-type': 'application/json; charset=utf-8' })
          response.end(JSON.stringify({ error: 'invalid_ssh_host' }))
          return
        }
        try {
          let output = ''
          let steps = []
          if (suppliedSsh !== '') {
            steps.push('SSH-соединение и установка relay')
            const script = new URL('../relay/setup.sh', import.meta.url)
            output = await new Promise((resolve, reject) => {
              const child = spawn(script.pathname, ['--ssh', suppliedSsh, '--origin', origin, '--gateway-origin', origin], {
                cwd: dirname(script.pathname),
                stdio: ['ignore', 'pipe', 'pipe'],
              })
              let text = ''
              const append = (chunk) => { text = `${text}${String(chunk)}`.slice(-8_000) }
              child.stdout.on('data', append)
              child.stderr.on('data', append)
              const timer = setTimeout(() => { child.kill('SIGTERM'); reject(new Error('relay setup timed out')) }, 120_000)
              child.on('error', (error) => { clearTimeout(timer); reject(error) })
              child.on('close', (code) => {
                clearTimeout(timer)
                if (code === 0) resolve(text.trim())
                else reject(new Error(text.trim() || `relay setup exited ${String(code)}`))
              })
            })
            steps.push('Туннель запущен')
          } else {
            steps.push('Сервер уже настроен: сохраняю адрес')
            const file = join(homedir(), '.dsh', 'dsh-remote', 'origins.json')
            await mkdir(dirname(file), { recursive: true })
            await writeFile(file, `${JSON.stringify({ origins: [origin] }, null, 2)}\n`, 'utf8')
          }
          if (restartGateway === undefined) throw new Error('gateway is not ready; restart DSH and try again')
          steps.push('Обновляю QR и сертификат')
          await restartGateway([origin])
          steps.push('Готово')
          response.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
          response.end(JSON.stringify({ ok: true, origin, output, steps }))
        } catch (error) {
          response.writeHead(500, { 'content-type': 'application/json; charset=utf-8' })
          response.end(JSON.stringify({ ok: false, error: error instanceof Error ? error.message : String(error) }))
        }
        return
      }

      // An address under our prefix that we did not define is a mistake, not a page:
      // answering with HTML here would hide a typo behind a working-looking screen.
      if (url.pathname.startsWith(`${ROUTE_PREFIX}/`)) {
        response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' })
        response.end('dsh-remote: not found\n')
        return
      }

      const language = pickLanguage(url, String(request.headers['accept-language'] ?? ''))
      const current = await currentPairing(state)
      const view = {
        pairing: { code: current.code },
        origin: current.origin,
        altOrigins: (current.origins ?? []).filter((value) => value !== current.origin),
        gateway: current.gateway,
        instanceId: gateway?.config.instanceId ?? state.instanceId,
        // Four is what fits above the fold on a laptop panel without pushing the QR out
        // of sight; the count line still says how many there are in total.
        devices: pairedDevices().slice(0, 4),
        qrSvg: await renderQr(current.pairUri),
      }
      response.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'content-language': language,
        'cache-control': 'no-store',
      })
      response.end(entryPage(language, view))
    },
  }), 'dsh-remote: phone entry page')

  ctx.effect(() => {
    let closed = false
    const upstreamPort = ctx.webServer.port
    const upstreamOrigin = `http://127.0.0.1:${String(upstreamPort)}`
    const port = Number(process.env.DSH_REMOTE_PORT ?? '3449')

    /**
     * The launch-token URL the gateway exchanges for an upstream session.
     *
     * DSH 0.2.2 exposes it through `connection.authenticatedUrl`; DSH 0.3.0 moved it to
     * the `webserver/entry-url` event published after readiness. It carries the process
     * launch token, so the value itself is never logged.
     */
    let upstreamLoginUrl

    /** Gateway lifecycle; created once the initial launch-URL lookup has run. */
    let supervisor
    /** Timer warning once when no launch URL ever materialises. */
    let loginWarning
    /** Pending collection after loader settlement. */
    let collectTimer
    /** Pending on-demand collection retry. */
    let retryTimer
    let retryIndex = 0
    let collectionAttempts = 0
    /** Whether a `webserver/entry-url` emission was seen, for the warning text. */
    let sawEntryUrl = false

    const clearLoginTimers = () => {
      if (loginWarning !== undefined) { clearTimeout(loginWarning); loginWarning = undefined }
      if (collectTimer !== undefined) { clearTimeout(collectTimer); collectTimer = undefined }
      if (retryTimer !== undefined) { clearTimeout(retryTimer); retryTimer = undefined }
    }

    /**
     * Remember a launch URL and make sure a running gateway picks it up.
     *
     * The initial start may already be in flight when the event arrives; the supervisor
     * restarts exactly once with the new URL. A repeated event carrying the same URL is
     * a no-op, so listening to every WebApp or `remote-connection` emission cannot leak
     * a second listener.
     *
     * @param {string} loginUrl - derived loopback launch URL.
     * @param {string} source - where the URL came from, for the log line.
     */
    const adoptLoginUrl = (loginUrl, source) => {
      if (closed || loginUrl === undefined || loginUrl === upstreamLoginUrl) return
      upstreamLoginUrl = loginUrl
      clearLoginTimers()
      logger.info('upstream login URL acquired (%s)', source)
      if (supervisor === undefined) return
      void supervisor.adoptLoginUrl(loginUrl).catch((error) => {
        logger.error('gateway restart with upstream login URL failed: %s', error instanceof Error ? error.message : String(error))
      })
    }

    /** Start one gateway with the supervisor's origins and current launch URL. */
    const startGatewayWith = (options) => startGateway({
      upstreamPort,
      stateDirectory: defaultStateDirectory(),
      port,
      ...(options.origins.length > 0 ? { origins: options.origins } : {}),
      ...(options.upstreamLoginUrl === undefined ? {} : { upstreamLoginUrl: options.upstreamLoginUrl }),
      onWarning: (message) => { logger.warn('%s', message) },
    })

    // 1. DSH 0.2.2: the connection service hands out the process launch URL directly.
    //    Prefer it whenever it exists; the 0.3.0 event path below is then not needed.
    const connection = ctx.connection
    if (typeof connection?.authenticatedUrl === 'function') {
      let authenticated
      try {
        authenticated = connection.authenticatedUrl(upstreamOrigin)
      } catch (error) {
        logger.warn('connection.authenticatedUrl failed: %s; waiting for webserver/entry-url', error instanceof Error ? error.message : String(error))
      }
      const derived = deriveUpstreamLoginUrl(authenticated, upstreamPort)
      if (derived !== undefined) {
        upstreamLoginUrl = derived
        logger.info('upstream login URL acquired (connection.authenticatedUrl)')
      } else if (authenticated !== undefined) {
        logger.warn('connection.authenticatedUrl returned no usable launch token; waiting for webserver/entry-url')
      }
    }

    // 2. DSH 0.3.0: collect the tokenized entry URL from the web server.
    //
    //    Register the listener synchronously during apply, before the loader settles and
    //    WebApp emits, so a cold start cannot lose the event. `global: true` keeps an
    //    emission from a WebApp mounted under another `webServer` isolation from being
    //    filtered out; the launch token is per Host root and the URL is rebuilt against
    //    this server's loopback port, so any verified token entry works. Entries are
    //    read after the synchronous dispatch, because Token's listener may be registered
    //    after ours.
    let offEntryUrl
    if (upstreamLoginUrl === undefined) {
      offEntryUrl = ctx.on('webserver/entry-url', (_baseUrl, entries) => {
        queueMicrotask(() => {
          if (closed) return
          sawEntryUrl = true
          const captured = upstreamLoginUrlFromEntries(entries, upstreamPort)
          if (captured !== undefined) adoptLoginUrl(captured, 'webserver/entry-url')
        })
      }, { global: true })

      /**
       * Emit the public collection event to read Token's contribution on demand.
       *
       * `remote-connection` reads the same link this way; `webserver/entry-url` is a
       * collection point, not a WebApp-private signal. Repeated attempts cover a plugin
       * loaded after WebApp (its emission already happened), WebApp configured not to
       * emit, and Token registering after the first attempt.
       */
      const collectLoginUrl = () => {
        if (closed || upstreamLoginUrl !== undefined) return
        collectionAttempts += 1
        const entries = []
        try {
          ctx.emit(ctx.webServer, 'webserver/entry-url', `${upstreamOrigin}/`, entries)
        } catch (error) {
          logger.warn('webserver/entry-url collection failed: %s', error instanceof Error ? error.message : String(error))
          return
        }
        const captured = upstreamLoginUrlFromEntries(entries, upstreamPort)
        if (captured !== undefined) adoptLoginUrl(captured, 'webserver/entry-url collection')
      }

      /** Ask for entries shortly after the loader settles; WebApp may emit first. */
      const collectAfterLoader = () => {
        if (closed || upstreamLoginUrl !== undefined || collectTimer !== undefined) return
        collectTimer = setTimeout(() => {
          collectTimer = undefined
          collectLoginUrl()
        }, LOGIN_URL_GRACE_MS)
        collectTimer.unref?.()
      }

      /** Retry on-demand collection with backoff until a URL arrives or attempts run out. */
      const scheduleRetry = () => {
        if (closed || upstreamLoginUrl !== undefined || retryIndex >= LOGIN_URL_RETRY_DELAYS_MS.length) return
        const delay = LOGIN_URL_RETRY_DELAYS_MS[retryIndex]
        retryIndex += 1
        retryTimer = setTimeout(() => {
          retryTimer = undefined
          if (closed || upstreamLoginUrl !== undefined) return
          collectLoginUrl()
          if (upstreamLoginUrl === undefined) scheduleRetry()
        }, delay)
        retryTimer.unref?.()
      }

      const loader = ctx.get('loader')
      const settled = typeof loader?.await === 'function' ? loader.await() : undefined
      if (settled === undefined) {
        collectAfterLoader()
      } else {
        void Promise.resolve(settled).then(() => {
          collectAfterLoader()
        }).catch((error) => {
          logger.warn('loader await failed while collecting launch URL: %s', error instanceof Error ? error.message : String(error))
          collectAfterLoader()
        })
      }
      // Retries are independent of loader settlement: if WebApp never emits or the
      // loader never resolves, collection still gets its chances and only then warns.
      scheduleRetry()

      loginWarning = setTimeout(() => {
        loginWarning = undefined
        if (closed || upstreamLoginUrl !== undefined) return
        logger.warn(
          'no upstream login URL after %d collection attempt(s) (%s): proxied requests will likely fail with 401',
          collectionAttempts,
          sawEntryUrl ? 'webserver/entry-url carried no tokenized entry' : 'no tokenized entry URL arrived',
        )
      }, LOGIN_URL_WAIT_MS)
      loginWarning.unref?.()
    }

    // 3. Start the gateway, restarting once if the launch URL arrives afterwards.
    supervisor = createGatewaySupervisor({
      start: startGatewayWith,
      origins: configuredOrigins(port),
      ...(upstreamLoginUrl === undefined ? {} : { upstreamLoginUrl }),
      onStarted: (started) => {
        gateway = started
        logger.info('gateway listening on %s', started.origin)
      },
      onStopped: (stopped) => {
        if (gateway === stopped) gateway = undefined
      },
    })
    restartGateway = (origins) => supervisor.restart(origins)

    void supervisor.start().catch((error) => {
      // A gateway that cannot start must not take the page down with it: the page still
      // shows a code and says what is wrong, and the person can act on that.
      logger.error('gateway failed: %s', error instanceof Error ? error.message : String(error))
    })

    return () => {
      closed = true
      clearLoginTimers()
      if (typeof offEntryUrl === 'function') offEntryUrl()
      restartGateway = undefined
      gateway = undefined
      // Wait for the listener to close: an awaited teardown keeps a reload from
      // racing the old socket against the new one on the same port.
      return supervisor.close().catch((error) => {
        logger.warn('gateway close failed: %s', error instanceof Error ? error.message : String(error))
      })
    }
  }, 'dsh-remote: gateway')

  logger.info('dsh-remote ready: %s (pairing window %ds)', ROUTE_PREFIX, WINDOW_MS / 1000)
}
