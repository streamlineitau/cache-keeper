import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Keeper, Snap, Status, Ttl } from '../types'
import {
  ACTIVE,
  ACTIVE_COLOR,
  DEFAULTS,
  HANDOFF_FORK,
  HANDOFF_ASK,
  HANDOFF_HEADINGS,
  HANDOFF_SYSTEM,
  INACTIVE,
  INACTIVE_COLOR,
  NEW_KEEPER,
  PING_PROMPT,
  WARM_OPTIONS,
  bandTickers,
  callUsd,
  decide,
  effectiveCache,
  fitTicker,
  fmtTokens,
  fmtUsd,
  guardNeeded,
  isLive,
  missingHeadings,
  redactSecrets,
  scanSecrets,
  tickText,
  handoffDoc,
  handoffEstimateUsd,
  handoffName,
  isPersonPrompt,
  toolLabel,
  labelFor,
  parseMode,
  pingEstimateUsd,
  priceFor,
  withFast,
  restartTokens,
  restartUsd,
  shortModel,
  statusTicker,
  strongParts,
  statusText,
  transcriptText,
  warmReadUsd,
} from './logic'
import type { Decision, Line } from './logic'

type Engine = EngineInterface

const snapAtom = atom({ plugin: 'cache-keeper', key: 'snap' } as const, null, { shape: 'snap-1' })
const keeperAtom = atom({ plugin: 'cache-keeper', key: 'keeper' } as const, NEW_KEEPER, { shape: 'keeper-1' })
/** Whether he turned the mod on in this chat (/cache-keeper-on): off, it draws, pings and asks nothing here. */
const onAtom = atom({ plugin: 'cache-keeper', key: 'isOn' } as const, false)

/** The pane an older build opened: closed at a start, so a reload leaves none behind. */
const OLD_BOARD = 'cache-board'
const TICK_MS = 15_000
/** Cells the bar keeps for its keep-warm dropdown: the mode and the control's own marks (it has no label). */
const WARM_ROOM = 14
const CHEAP_MODEL = 'claude-haiku-5-5'

type Handoff = { path?: string; doc?: string; usd: number; how: string; copied?: boolean; error?: string }

// The module's own memory: it starts over on a reload; what must last is in $.state.
const mem = {
  sessionId: '',
  cwd: '',
  label: '',
  status: 'idle' as Status,
  /** A ping or a handoff in flight. */
  busyWork: false,
  ticking: false,
  timer: undefined as { cancel: () => void } | undefined,
  lastDrop: undefined as { text: string; at: number } | undefined,
  /** What session.start said: a person at the prompt. */
  interactive: undefined as boolean | undefined,
  /** When the label was last looked up: the desktop app retitles a chat after its first messages. */
  labelAt: 0,
  /** Fast mode, as the desktop app reports it: it doubles Opus 5.5's price. */
  fast: false,
  lastStatus: '',
  /** Turned on in this chat (read from the store at start). */
  on: false,
  /** The last measure, for the status line's seconds between ticks. */
  lastSnap: undefined as Snap | undefined,
  /** The surfaces attached now: the desktop app while the chat is on screen, a terminal. */
  surfaces: new Set<string>(),
  /** The desktop app and terminals that drew the band since the start, until they detach. */
  drawnBy: new Set<string>(),
  statusTimer: undefined as { cancel: () => void } | undefined,
}

/** How long the cold-send question waits before the message goes anyway. */
const ASK_TIMEOUT_MS = 3 * 60_000

/** This chat's cache, priced. */
async function measure($: Engine): Promise<Snap> {
  const [usage, model, now, k] = await Promise.all([
    $.session.usage(),
    $.session.model(),
    $.clock.now(),
    read($, keeperAtom),
  ])
  const pc = usage.promptCache
  const ttl: Ttl = pc?.ttl ?? '5m'
  const tokens = restartTokens(pc?.recacheTokens, usage.context.tokens)
  const price = withFast(priceFor(model), mem.fast)
  const switched = k.cacheModel !== undefined && k.cacheModel !== model
  const cache = switched ? { ...effectiveCache(pc, k, model, now), isWarm: false } : effectiveCache(pc, k, model, now)
  const snap: Snap = {
    now,
    model,
    modelLabel: price?.label ?? shortModel(model),
    priced: price !== undefined,
    tokens,
    hasCache: cache.hasCache,
    isWarm: cache.isWarm,
    expiresAt: cache.expiresAt,
    ttl,
    restartUsd: price ? restartUsd(price, tokens, ttl) : 0,
    warmUsd: price ? warmReadUsd(price, tokens) : 0,
    pingUsd: k.lastPingUsd ?? (price ? pingEstimateUsd(price, tokens) : 0),
    handoffUsd: price ? handoffEstimateUsd(price, tokens) : 0,
    status: mem.status,
    missCauses: switched ? ['model changed'] : (pc?.lastMissCauses ?? []).map(String),
    sessionUsd: usage.cost?.usd,
    note: '',
  }
  snap.note = describe(decideFor(snap, k))
  return snap
}

function decideFor(s: Snap, k: Keeper): Decision {
  return decide({
    now: s.now,
    status: s.status,
    cache: { hasCache: s.hasCache, isWarm: s.isWarm, expiresAt: s.expiresAt, ttl: s.ttl },
    priced: s.priced,
    restartUsd: s.restartUsd,
    pingUsd: s.pingUsd,
    handoffUsd: s.handoffUsd,
    keeper: k,
    settings: DEFAULTS,
  })
}

function describe(d: Decision): string {
  if (d.act === 'ping') {
    return 'pinging now'
  }
  if (d.act === 'letGo') {
    return 'letting go'
  }
  return d.why
}

async function tick($: Engine): Promise<void> {
  // Off in this chat: no measure, no ping, no handoff.
  if (mem.ticking || mem.sessionId === '' || !mem.on) {
    return
  }
  mem.ticking = true
  try {
    let snap = await measure($)
    if (!mem.busyWork) {
      const d = decideFor(snap, await read($, keeperAtom))
      if (d.act === 'ping') {
        await ping($, snap)
      } else if (d.act === 'letGo') {
        await letGo($, snap, d.why)
      }
      if (d.act !== 'wait') {
        snap = await measure($)
      }
    }
    await update($, snapAtom, () => snap)
    mem.lastSnap = snap
    showStatus($, snap.now)
    if (snap.now - mem.labelAt > 10 * 60_000) {
      mem.labelAt = snap.now
      await findLabel($)
    }
  } catch {
    // A tick that fails leaves the next one to try again.
  } finally {
    mem.ticking = false
  }
}

/**
 * The status line under the chat box, "Status: 🟢 Active - 52:42 left" and
 * then "Status: 🔴 Inactive": it ticks each second while someone is
 * attached. Plain text, under the mod's name: the app draws both that way.
 */
function showStatus($: Engine, now: number): void {
  const snap = mem.lastSnap
  const text = !mem.on || snap === undefined ? '' : tickText(statusTicker(snap, now), now)
  if (text !== mem.lastStatus) {
    mem.lastStatus = text
    $.ui.status(text === '' ? undefined : text)
  }
  // Its seconds tick only while it shows a clock and someone can see it: a screen attached, or one that drew the bar.
  const looking = mem.surfaces.size > 0 || mem.drawnBy.size > 0
  const ticking = text !== '' && looking && snap !== undefined && snap.expiresAt !== undefined && isLive(snap, now)
  if (ticking && mem.statusTimer === undefined) {
    mem.statusTimer = $.clock.every(1000, () => {
      void statusTick($)
    })
  } else if (!ticking && mem.statusTimer !== undefined) {
    mem.statusTimer.cancel()
    mem.statusTimer = undefined
  }
}

/** Each second while the status line shows a clock: it moves on, and stops once the line has none. */
async function statusTick($: Engine): Promise<void> {
  showStatus($, await $.clock.now())
}

/**
 * A pick in the bar's keep-warm dropdown. The mode in use again changes
 * nothing: no fresh budget, and a chat that was let go stays let go.
 */
async function pickWarm($: Engine, value: string): Promise<void> {
  const mode = parseMode(value)
  if (mode === undefined) {
    // Not one of the three modes: nothing runs.
    return
  }
  const said = !mem.on
    ? OFF_TEXT
    : (await read($, keeperAtom)).mode === mode
      ? `Keep-warm is already ${mode} for this chat.`
      : await warmCommand($, mode)
  $.ui.toast(said)
}

const OFF_TEXT = 'Cache-Keeper is off in this chat. /cache-keeper-on turns it on.'

/** /cache-keeper-on and -off: the switch for this chat, kept in the store so a reload or a restart keeps it. */
async function setOn($: Engine, on: boolean): Promise<string> {
  mem.on = on
  await $.store.set(`on:${mem.sessionId}`, on)
  await update($, onAtom, () => on)
  if (on) {
    void tick($)
    return (
      'Cache-Keeper is on in this chat. The status under the chat box counts the cache down (green while active, red once ' +
      "inactive). The bar above the prompt adds the context size, what rewriting the cache would cost and the chat's cost so " +
      "far. It keeps the cache warm while that's cheaper than a rewrite (the dropdown on that bar: Auto, On or Off), and asks " +
      'before an expensive cold send. /cache-keeper-off turns it off.'
    )
  }
  mem.lastSnap = undefined
  showStatus($, await $.clock.now())
  return 'Cache-Keeper is off in this chat: no status, no keep-warm pings and no cold-send question here. /cache-keeper-on turns it back on.'
}

/** Whether the mod runs in this chat: the stored switch, else on for a chat an older build kept a board row for, from before the switch. */
async function readOn($: Engine): Promise<boolean> {
  const stored = await $.store.get(`on:${mem.sessionId}`)
  if (typeof stored === 'boolean') {
    return stored
  }
  const on = (await $.store.get(`chat:${mem.sessionId}`)) !== undefined
  await $.store.set(`on:${mem.sessionId}`, on)
  return on
}

async function ping($: Engine, snap: Snap): Promise<void> {
  mem.busyWork = true
  try {
    const startedAt = await $.clock.now()
    const r = await $.model.fork({ prompt: PING_PROMPT })
    const price = withFast(priceFor(snap.model), mem.fast)
    if (r.isAnswered) {
      const usd = price ? callUsd(price, r.usage, snap.ttl) : 0
      const hit = r.usage.cache_read_input_tokens
      const isGood = hit >= 0.5 * snap.tokens
      await update($, keeperAtom, k => ({
        ...k,
        pings: k.pings + 1,
        spentUsd: k.spentUsd + usd,
        lastPingAt: startedAt,
        lastGoodPingAt: isGood ? startedAt : k.lastGoodPingAt,
        pingModel: snap.model,
        lastPingUsd: usd,
        lastPingNote: isGood
          ? `${fmtUsd(usd)}, read ${fmtTokens(hit)} from the cache`
          : `found the cache cold (read ${fmtTokens(hit)} of ${fmtTokens(snap.tokens)})`,
        letGo: isGood ? k.letGo : true,
      }))
      if (!isGood) {
        notice($, 'Stopped keeping this chat warm: a ping found its cache cold.')
      }
    } else {
      await update($, keeperAtom, k => ({ ...k, lastPingAt: startedAt, lastPingNote: `no answer (${r.reason})` }))
    }
  } finally {
    mem.busyWork = false
  }
}

async function letGo($: Engine, snap: Snap, why: string): Promise<void> {
  mem.busyWork = true
  try {
    const h = await writeHandoff($, snap, false)
    await update($, keeperAtom, k => ({
      ...k,
      letGo: true,
      spentUsd: k.spentUsd + h.usd,
      handoffPath: h.path ?? k.handoffPath,
    }))
    notice(
      $,
      `Let this chat go cold: ${why} (${fmtUsd(snap.restartUsd)}).` +
        (h.path ? ` Handoff saved to ${h.path}` : ' The handoff could not be saved as a file: it follows here.'),
    )
    if (h.path === undefined && h.doc !== undefined) {
      $.ui.log(h.doc)
    }
  } finally {
    mem.busyWork = false
  }
}

/** A brief for a fresh chat: from the warm cache, else from the transcript by a small model. */
async function writeHandoff($: Engine, snap: Snap, copy: boolean, unsent?: string): Promise<Handoff> {
  let brief: string | undefined
  let usd = 0
  let how = ''
  if (snap.isWarm) {
    const r = await $.model.fork({ prompt: HANDOFF_FORK })
    if (r.isAnswered && r.text.trim() !== '') {
      brief = r.text
      const price = withFast(priceFor(snap.model), mem.fast)
      usd = price ? callUsd(price, r.usage, snap.ttl) : 0
      how = "by this chat's model from its warm cache"
    }
  }
  if (brief === undefined) {
    const got = await $.session.messages({ last: 300 })
    const messages = Array.isArray(got) ? got : []
    const lines: Line[] = messages.map(m => ({
      role: m.role,
      text: m.text,
      tools: m.toolUses.map(t => toolLabel(t.tool, t.input)),
    }))
    const r = await $.model.complete({
      model: CHEAP_MODEL,
      system: HANDOFF_SYSTEM,
      prompt: `<transcript>\n${transcriptText(lines, 120_000)}\n</transcript>\n\n${HANDOFF_ASK}`,
      maxTokens: 3000,
    })
    if (r.isAnswered && r.text.trim() !== '') {
      brief = r.text
      const price = priceFor(CHEAP_MODEL)
      usd = price ? callUsd(price, r.usage, '5m') : 0
      how = 'by Haiku from the transcript'
    }
  }
  if (brief === undefined) {
    return { usd, how, error: 'no model answered' }
  }
  const transcript = (await $.session.info()).transcriptPath
  // The mod's own handoff never fails over a secret: it takes each one out and says so.
  const clean = redactSecrets(brief)
  const doc = handoffDoc({
    label: mem.label,
    cwd: mem.cwd,
    model: snap.modelLabel,
    now: snap.now,
    brief: clean.text,
    how,
    unsent,
    transcript: transcript === '' ? undefined : transcript,
    previous: (await read($, keeperAtom)).handoffPath,
    removed: clean.hits.length,
  })
  const path = await saveHandoff($, doc, snap.now)
  let copied = false
  if (copy && (await $.session.surfaces()).includes('terminal')) {
    try {
      await $.ui.copy({ text: doc, surface: 'terminal' })
      copied = true
    } catch {
      // No clipboard: the file and the chat still hold it.
    }
  }
  await update($, keeperAtom, k => ({ ...k, handoffPath: path ?? k.handoffPath }))
  return { path, doc, usd, how, copied }
}

/**
 * Saves a handoff where the mod keeps them, under a name no file has yet: a
 * write that finds the name taken writes nothing, and the next name is tried.
 */
async function saveHandoff($: Engine, doc: string, now: number): Promise<string | undefined> {
  const home = (await $.env.get('USERPROFILE')) ?? (await $.env.get('HOME'))
  if (home === undefined) {
    return undefined
  }
  const base = `${home.replace(/\\/g, '/')}/.claude/cache-keeper/handoffs/${handoffName(now, mem.cwd).replace(/\.md$/, '')}`
  for (let n = 1; n <= 50; n++) {
    const path = n === 1 ? `${base}.md` : `${base}-${n}.md`
    try {
      const r = await $.fs.write(path, doc, { ifVersion: 0 })
      if (r.isSet) {
        return path
      }
    } catch {
      return undefined
    }
  }
  return undefined
}

/**
 * save_handoff, the tool the session-handoff skill calls: the brief is
 * checked (every heading, nothing that looks like a secret) and refused with
 * what to fix, so the model can write it again; the tool alone names the file.
 */
async function saveHandoffTool($: Engine, input: Record<string, unknown>): Promise<string> {
  const brief = typeof input.brief === 'string' ? input.brief : ''
  if (brief.trim() === '') {
    return 'Not saved: give the brief as `brief`, in markdown.'
  }
  const missing = missingHeadings(brief)
  if (missing.length > 0) {
    return `Not saved: the brief needs these headings, each on a line of its own as "## <heading>": ${missing.join('; ')}. Add them and call save_handoff again.`
  }
  const hits = scanSecrets(brief)
  if (hits.length > 0) {
    const where = hits.map(h => `line ${h.line} looks like ${h.kind}`).join('; ')
    return `Not saved: ${where}. Take ${hits.length === 1 ? 'it' : 'them'} out (say where a secret is kept, never its value) and call save_handoff again.`
  }
  const now = await $.clock.now()
  const model = await $.session.model()
  const transcript = (await $.session.info()).transcriptPath
  const doc = handoffDoc({
    label: mem.label,
    cwd: mem.cwd,
    model: priceFor(model)?.label ?? shortModel(model),
    now,
    brief,
    how: 'by Claude in the chat',
    transcript: transcript === '' ? undefined : transcript,
    previous: (await read($, keeperAtom)).handoffPath,
  })
  const path = await saveHandoff($, doc, now)
  if (path === undefined) {
    return "Not saved: the handoffs folder couldn't be written. Give the person the brief in your reply instead, to paste into a new chat."
  }
  await update($, keeperAtom, k => ({ ...k, handoffPath: path }))
  return `Saved to ${path}. Tell the person: in a new chat, say "Read ${path} and carry on from it", or paste the file.`
}

/** A handoff he asked for: saved, copied where a clipboard can be reached, and shown in the answer when inline. */
async function handoffNow($: Engine, inline: boolean): Promise<string> {
  if (mem.busyWork) {
    return 'Busy with a ping or a handoff: try again in a minute.'
  }
  mem.busyWork = true
  try {
    const snap = await measure($)
    const h = await writeHandoff($, snap, true)
    if (h.error !== undefined) {
      return `No handoff: ${h.error}.`
    }
    const where = h.path ? `saved to ${h.path}` : "couldn't be saved as a file"
    const head = `Handoff written ${h.how} (${fmtUsd(h.usd)}), ${where}${h.copied ? ' and copied' : ''}.`
    if (!inline || h.copied) {
      return `${head} Open a new chat and paste it.`
    }
    return `${head} Open a new chat and paste the file, or the brief below:\n\n${h.doc ?? ''}`
  } finally {
    mem.busyWork = false
  }
}

/** An event he should see: a toast where one is drawn, and a notice line in the transcript. */
function notice($: Engine, text: string): void {
  $.ui.toast(text)
  $.ui.log(text)
}

type Pick = 'send' | 'handoff' | 'cancel' | 'nobody' | 'timeout'

/**
 * The cold-send question, in the engine's own question card. Only an explicit
 * pick of Cancel (or words typed under Other) holds a message. A card that
 * can't be shown or is closed is `nobody`, one left unanswered for three
 * minutes is `timeout`: both let the message go, so the guard fails open.
 */
async function askCold($: Engine, snap: Snap): Promise<Pick> {
  const cost = fmtUsd(snap.restartUsd)
  const cause = snap.missCauses.length > 0 ? ` (${snap.missCauses.join(', ')})` : ''
  const said = `This chat's prompt cache is cold${cause}. Sending writes about ${fmtTokens(snap.tokens)} tokens to the cache again: about ${cost} at API prices.`
  const question = `${said} Send it?`
  const send = `Send (${cost})`
  let timer: { cancel: () => void } | undefined
  const timeout = new Promise<Pick>(resolve => {
    timer = $.clock.after(ASK_TIMEOUT_MS, () => resolve('timeout'))
  })
  const asked = $.ui
    .ask(
      question,
      { header: 'Cold cache', options: [send, 'Hand off instead', 'Cancel'] },
    )
    .then((pick): Pick => {
      const said = pick.trim().toLowerCase()
      return said.startsWith('send') ? 'send' : said.startsWith('hand off') ? 'handoff' : 'cancel'
    })
    .catch((): Pick => 'nobody')
  try {
    return await Promise.race([asked, timeout])
  } finally {
    timer?.cancel()
  }
}

/** /cache-guard-preview: the guard's card with this chat's numbers; nothing is sent or written. */
async function previewGuard($: Engine): Promise<string> {
  if (!mem.on) {
    return OFF_TEXT
  }
  const snap = await measure($)
  const pick = await askCold($, { ...snap, isWarm: false })
  const told: Record<Pick, string> = {
    send: 'you would have sent the message',
    handoff: 'a handoff would have been written (with your message at its end) and the message not sent',
    cancel: 'the message would have been held (the same message again within a minute goes through)',
    nobody: "the card couldn't be shown or was closed, so the message would have gone",
    timeout: 'nobody answered for three minutes, so the message would have gone',
  }
  const real = guardNeeded(snap, snap.priced, snap.restartUsd, DEFAULTS)
  return `Preview only: ${told[pick]}. Right now the cache is ${snap.isWarm ? 'warm' : 'cold'}, so a send would ${real ? 'show this card' : 'go straight through'}.`
}

/** The cold-send guard: undefined lets the prompt go. Off in this chat, it never asks. */
async function guard($: Engine, text: string): Promise<{ drop: string } | undefined> {
  if (!mem.on) {
    return undefined
  }
  const snap = await measure($)
  if (!guardNeeded(snap, snap.priced, snap.restartUsd, DEFAULTS)) {
    return undefined
  }
  if (mem.lastDrop !== undefined && mem.lastDrop.text === text && snap.now - mem.lastDrop.at < 60_000) {
    mem.lastDrop = undefined
    return undefined
  }
  if (!(await isAttended($))) {
    // Nobody at the prompt (a -p run, a script): never hold a prompt there.
    return undefined
  }
  const pick = await askCold($, snap)
  const cost = fmtUsd(snap.restartUsd)
  if (pick === 'send') {
    return undefined
  }
  if (pick === 'nobody' || pick === 'timeout') {
    $.ui.log(
      `${pick === 'timeout' ? 'No answer in three minutes' : "The cold-cache question couldn't be shown or was closed"}, so your message went (about ${cost} at API prices).`,
    )
    return undefined
  }
  if (pick === 'handoff') {
    mem.busyWork = true
    try {
      const h = await writeHandoff($, snap, true, text)
      return {
        drop: h.path
          ? `Not sent. Handoff saved to ${h.path}${h.copied ? ' and copied' : ''}, your message at its end: open a new chat and paste it.`
          : `Not sent. ${h.error ?? "The handoff couldn't be saved."}`,
      }
    } finally {
      mem.busyWork = false
    }
  }
  // He chose Cancel: hold this send once, and say so where he can see it.
  mem.lastDrop = { text, at: snap.now }
  const why = `Not sent: this chat's cache is cold, so sending would write about ${fmtTokens(snap.tokens)} tokens to the cache again (about ${cost} at API prices). Send the same message again within a minute to send it anyway.`
  $.ui.log(why)
  return { drop: why }
}

/**
 * After a main-thread turn moved the cache's expiry (the engine raises
 * session.measure after each turn, never for a fork): note the model that
 * wrote it, since a switch to another model starts cold, and start a new idle
 * stretch with a fresh keep-warm budget.
 */
async function noteCacheModel($: Engine, expiresAt: number | undefined): Promise<void> {
  if (expiresAt === undefined || (await read($, keeperAtom)).cacheAt === expiresAt) {
    return
  }
  const model = await $.session.model()
  await update($, keeperAtom, k => ({
    ...k,
    cacheModel: model,
    cacheAt: expiresAt,
    spentUsd: 0,
    pings: 0,
    letGo: false,
  }))
}

/** A person is at this chat: the desktop app says so, or a terminal or surface is attached. */
async function isAttended($: Engine): Promise<boolean> {
  if ((await $.env.get('CLAUDE_CODE_SESSION_ATTENDED')) === '1' || mem.interactive === true) {
    return true
  }
  return (await $.session.surfaces()).length > 0
}

/**
 * The board is gone. At a start, the row an older build kept for this chat
 * leaves the shared store (`readOn` has read it by then, for a chat from before
 * the switch), and a board pane that build left open is closed.
 */
async function dropBoard($: Engine): Promise<void> {
  const left = [
    () => $.store.delete(`chat:${mem.sessionId}`),
    () => $.store.delete(`ctl:${mem.sessionId}`),
    () => $.ui.close({ id: OLD_BOARD }),
  ]
  for (const drop of left) {
    try {
      await drop()
    } catch {
      // Nothing of it was left here.
    }
  }
}

async function start($: Engine, cwd: string, interactive: boolean): Promise<void> {
  mem.cwd = cwd
  mem.interactive = interactive
  mem.sessionId = await $.session.id()
  mem.label = labelFor(cwd, undefined)
  const info = await $.session.info()
  mem.status = info.state?.status ?? 'idle'
  mem.on = await readOn($)
  await update($, onAtom, () => mem.on)
  mem.surfaces = new Set(await $.session.surfaces())
  await dropBoard($)
  // A reload starts the module's memory over: clear what the last build left in the status line.
  mem.lastStatus = ''
  $.ui.status(undefined)
  await $.command.register({
    name: 'cache-keeper-on',
    description: "Turn Cache-Keeper on in this chat: the cache countdown beside the prompt, keep-warm and the cold-send question",
  })
  await $.command.register({ name: 'cache-keeper-off', description: 'Turn Cache-Keeper off in this chat' })
  await $.command.register({
    name: 'cache',
    description: "Cache-Keeper: is this chat's prompt cache warm, how long is left, and what a cold restart would cost",
  })
  await $.command.register({
    name: 'cache-handoff',
    description: 'Cache-Keeper: write a handoff brief for a fresh chat and save it',
  })
  await $.command.register({
    name: 'cache-guard-preview',
    description: "Cache-Keeper: show the card that asks before a cold send, with this chat's numbers (sends nothing)",
  })
  await $.command.register({
    name: 'cache-warm',
    description: 'Cache-Keeper: keep this chat warm: auto (big chats), on (any size) or off',
    argumentHint: 'auto|on|off',
  })
  await $.tool.register({
    name: 'save_handoff',
    description:
      "Saves a handoff brief so a fresh chat can carry on this one's work. Call it only when the person asks for a handoff " +
      '(the session-handoff skill says how to write the brief). Give the brief alone: this tool names the file, saves it ' +
      "without overwriting any other, and links it to this chat's last handoff. It refuses a brief that leaves out a heading " +
      'or holds something that looks like a key or password, and says what to fix.',
    inputSchema: {
      type: 'object',
      properties: {
        brief: {
          type: 'string',
          description: `The brief in markdown, with these ## headings in this order: ${HANDOFF_HEADINGS.join('; ')}.`,
        },
      },
      required: ['brief'],
      additionalProperties: false,
    },
  })
  mem.timer?.cancel()
  mem.timer = $.clock.every(TICK_MS, () => {
    void tick($)
  })
  void tick($)
}

/** This chat's own title and fast mode, from the desktop app (read only); undefined elsewhere. */
async function desktopSelf($: Engine): Promise<{ title?: string; fast?: boolean } | undefined> {
  const hostId = await $.env.get('CLAUDE_CODE_HOST_SESSION_ID')
  if (hostId === undefined || hostId === '') {
    return undefined
  }
  try {
    const r = await $.mcp.call('ccd_session_mgmt', 'get_session', { session_id: 'self' })
    for (const block of r.content) {
      if (block.type !== 'text' || block.text === undefined) {
        continue
      }
      const me = JSON.parse(block.text) as { title?: string; fastMode?: { state?: string } }
      return { title: me.title || undefined, fast: me.fastMode?.state === 'on' }
    }
  } catch {
    // Not the desktop app, or it can't say: the folder will do.
  }
  return undefined
}

async function findLabel($: Engine): Promise<void> {
  const self = await desktopSelf($)
  mem.fast = self?.fast === true
  const title = self?.title
  if (title !== undefined) {
    const folder = mem.cwd.split(/[\\/]/).filter(Boolean).pop() ?? mem.cwd
    mem.label = `${title.length > 60 ? `${title.slice(0, 59)}…` : title} (${folder})`
    return
  }
  try {
    const messages = await $.session.messages()
    const first = messages.find(
      m => m.role === 'user' && m.text.trim() !== '' && !/^\s*(<|This session is being continued)/.test(m.text),
    )
    mem.label = labelFor(mem.cwd, first?.text)
  } catch {
    // The folder alone will do.
  }
}

async function freshSnap($: Engine): Promise<void> {
  if (mem.sessionId === '' || mem.ticking || !mem.on) {
    return
  }
  const snap = await measure($)
  await update($, snapAtom, () => snap)
  mem.lastSnap = snap
  showStatus($, snap.now)
}

async function newStretch($: Engine): Promise<void> {
  await update($, keeperAtom, k => ({ ...k, spentUsd: 0, pings: 0, letGo: false }))
}

async function cacheCommand($: Engine): Promise<string> {
  if (!mem.on) {
    return OFF_TEXT
  }
  const snap = await measure($)
  await update($, snapAtom, () => snap)
  mem.lastSnap = snap
  return statusText(snap, await read($, keeperAtom))
}

async function warmCommand($: Engine, args: string): Promise<string> {
  if (!mem.on) {
    return OFF_TEXT
  }
  const mode = parseMode(args)
  if (mode === undefined) {
    return 'Use /cache-warm auto (big chats only), on (any size) or off.'
  }
  await update($, keeperAtom, k => ({
    ...k,
    mode,
    letGo: false,
    spentUsd: mode === 'off' ? k.spentUsd : 0,
    pings: 0,
  }))
  void tick($)
  return mode === 'off'
    ? 'Keep-warm is off for this chat.'
    : `Keep-warm is ${mode} for this chat${mode === 'auto' ? ` (chats whose restart would cost ${fmtUsd(DEFAULTS.bigUsd)} or more)` : ''}, with a fresh budget.`
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await start($, e.cwd, e.isInteractive)
    return next(e)
  })

  on('session.attach', async ($, e, next) => {
    // Someone is looking again: the status line's seconds tick.
    mem.surfaces.add(e.surface)
    showStatus($, await $.clock.now())
    return next(e)
  })

  on('session.detach', async ($, e, next) => {
    mem.surfaces.delete(e.surface)
    mem.drawnBy.delete(e.surface)
    showStatus($, await $.clock.now())
    return next(e)
  })

  on('session.state', async ($, e, next) => {
    mem.status = e.status
    return next(e)
  })

  on('session.measure', async ($, e, next) => {
    if (e.changed.includes('promptCache')) {
      await noteCacheModel($, e.promptCache?.expiresAt)
      await freshSnap($)
    }
    return next(e)
  })

  on('prompt.submit', async ($, e, next) => {
    if (isPersonPrompt(e) && mem.sessionId !== '') {
      const verdict = await guard($, e.text)
      if (verdict !== undefined) {
        return verdict
      }
    }
    // The main thread is about to send: the cache is used, and a new idle stretch starts.
    // A slash command may be answered without a request: its turn's end starts one if it used the cache.
    if (e.command === undefined) {
      await newStretch($)
    }
    return next(e)
  }).catch(($, e, next) => next(e))

  on('command.run', { command: 'cache-keeper-on' }, async $ => ({ text: await setOn($, true) }))

  on('command.run', { command: 'cache-keeper-off' }, async $ => ({ text: await setOn($, false) }))

  on('command.run', { command: 'cache' }, async $ => ({ text: await cacheCommand($) }))

  on('command.run', { command: 'cache-handoff' }, async $ => ({ text: await handoffNow($, true) }))

  on('command.run', { command: 'cache-guard-preview' }, async $ => ({ text: await previewGuard($) }))

  on('command.run', { command: 'cache-warm' }, async ($, e) => ({ text: await warmCommand($, e.args) }))

  on('tool.run', { tool: /^mcp__cache-keeper__save_handoff$/ }, async ($, e) => {
    const raw = e as unknown as Record<string, unknown>
    const args = (raw.input && typeof raw.input === 'object' ? raw.input : raw) as Record<string, unknown>
    return { result: await saveHandoffTool($, args) }
  }).catch(() => ({
    result: 'Not saved: the mod failed while saving. Give the person the brief in your reply instead, to paste into a new chat.',
  }))

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const isOn = await read($, onAtom)
    const snap = await read($, snapAtom)
    if (e.props.hasSurvey || !isOn || snap === null) {
      return next(e)
    }
    const now = await $.clock.now()
    const keeper = await read($, keeperAtom)
    const t = fitTicker(bandTickers(snap, now), Math.max(10, e.props.bodyColumns - WARM_ROOM))
    // The app's own dropdown, in its font and with its menu: a click away shuts it, and the mode in use is the one shown.
    const pick = (value: string) => pickWarm($, value)
    if (e.surface === 'desktop' || e.surface === 'terminal') {
      // A screen that draws the bar is one someone looks at: the status's seconds tick from the next check.
      mem.drawnBy.add(e.surface)
      // Here a clock module ticks the seconds; the phone and VS Code draw no Client, so they get minutes.
      const { Box, Client, Select } = $.ui.resolve(e)
      return (
        <Box>
          <Client
            key="band"
            module="./clock.tsx"
            flexGrow={1}
            props={{
              ...t,
              now,
              dim: true,
              strongWarm: ACTIVE,
              strongCold: INACTIVE,
              colorWarm: ACTIVE_COLOR,
              colorCold: INACTIVE_COLOR,
            }}
          />
          <Select key="warm" options={WARM_OPTIONS} value={keeper.mode} onSelect={pick} />
        </Box>
      )
    }
    const { Box, Select, Text } = $.ui.resolve(e)
    const [before, word, after] = strongParts(tickText(t, now, true))
    const color = word === ACTIVE ? ACTIVE_COLOR : INACTIVE_COLOR
    return (
      <Box>
        <Text dimColor>
          {before}
          {word === '' ? null : (
            <Text weight="bold" dimColor={false} color={color}>
              {word}
            </Text>
          )}
          {`${after} `}
        </Text>
        <Select key="warm" options={WARM_OPTIONS} value={keeper.mode} onSelect={pick} />
      </Box>
    )
  })
}
