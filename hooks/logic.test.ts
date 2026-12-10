import { describe, expect, test } from 'claude-code/testing'

import type { Keeper, Snap } from '../types'
import {
  DEFAULTS,
  MARGIN_MS,
  NEW_KEEPER,
  RETRY_MS,
  TTL_MS,
  CLOCK,
  GREEN,
  HANDOFF_ASK,
  HANDOFF_HEADINGS,
  RED,
  WARM_OPTIONS,
  missingHeadings,
  redactSecrets,
  scanSecrets,
  statusTicker,
  strongParts,
  bandTickers,
  fitTicker,
  fmtClock,
  tickText,
  callUsd,
  decide,
  effectiveCache,
  fmtLeft,
  fmtTokens,
  fmtUsd,
  guardNeeded,
  handoffEstimateUsd,
  handoffName,
  isPersonPrompt,
  labelFor,
  parseMode,
  pingEstimateUsd,
  priceFor,
  withFast,
  restartTokens,
  restartUsd,
  handoffDoc,
  toolLabel,
  transcriptText,
} from './logic'
import type { DecideInput, Price } from './logic'

const OPUS = priceFor('claude-opus-5-5') as Price
const T0 = 1_000_000_000_000
const HOUR = 60 * 60_000

function near(actual: number, expected: number): void {
  expect(Math.abs(actual - expected) < 1e-9).toBe(true)
}

function input(over: Partial<DecideInput> = {}, keeper: Partial<Keeper> = {}): DecideInput {
  return {
    now: T0,
    status: 'idle',
    cache: { hasCache: true, isWarm: true, expiresAt: T0 + 3 * 60_000, ttl: '1h' },
    priced: true,
    restartUsd: 3.2,
    pingUsd: 0.08,
    handoffUsd: 0.12,
    keeper: { ...NEW_KEEPER, ...keeper },
    settings: DEFAULTS,
    ...over,
  }
}

describe('prices', () => {
  test('model ids find their list price', async () => {
    expect(priceFor('claude-opus-5-5')?.label).toBe('Opus 5.5')
    expect(priceFor('claude-opus-5-5[1m]')?.label).toBe('Opus 5.5')
    expect(priceFor('us.anthropic.claude-opus-5-5-v1:0')?.label).toBe('Opus 5.5')
    expect(priceFor('claude-fable-5-2')?.label).toBe('Fable 5.2')
    expect(priceFor('claude-fable-5')?.label).toBe('Fable 5')
    expect(priceFor('claude-opus-5')?.label).toBe('Opus 5')
    expect(priceFor('claude-opus-5-20260301')?.label).toBe('Opus 5')
    expect(priceFor('claude-sonnet-5-5')?.label).toBe('Sonnet 5.5')
    expect(priceFor('claude-haiku-4-5')?.label).toBe('Haiku 4.5')
    expect(priceFor('claude-opus-5-7')).toBe(undefined)
    expect(priceFor('gpt-something')).toBe(undefined)
  })

  test('a cold restart writes the prefix at the write price', async () => {
    near(restartUsd(OPUS, 400_000, '1h'), 3.2)
    near(restartUsd(OPUS, 400_000, '5m'), 2.0)
    const fable = priceFor('claude-fable-5-2') as Price
    near(restartUsd(fable, 400_000, '1h'), 6.4)
  })

  test("only a person's own words are guarded", async () => {
    for (const kind of ['composer', 'bridge', 'sdk', 'unclassified']) {
      expect(isPersonPrompt({ origin: { kind } })).toBe(true)
    }
    for (const kind of ['task-notification', 'scheduled-trigger', 'peer', 'plugin', 'channel', 'coordinator']) {
      expect(isPersonPrompt({ origin: { kind } })).toBe(false)
    }
    expect(isPersonPrompt({ origin: { kind: 'composer' }, isMeta: true })).toBe(false)
    expect(isPersonPrompt({ origin: { kind: 'composer' }, command: { name: 'cache' } })).toBe(false)
  })

  test("fast mode doubles Opus 5.5's prices and leaves the rest alone", async () => {
    near(restartUsd(withFast(OPUS, true) as Price, 400_000, '1h'), 6.4)
    expect(withFast(OPUS, false)).toBe(OPUS)
    const fable = priceFor('claude-fable-5-2')
    expect(withFast(fable, true)).toBe(fable)
  })

  test('Haiku 5.5 bills a long request at the long rates', async () => {
    const haiku = priceFor('claude-haiku-5-5') as Price
    near(restartUsd(haiku, 50_000, '5m'), (50_000 * 0.1 * 1.25) / 1e6)
    near(restartUsd(haiku, 200_000, '5m'), (200_000 * 0.5 * 1.25) / 1e6)
  })

  test("a call's cost comes from its usage", async () => {
    const usd = callUsd(
      OPUS,
      { input_tokens: 50, output_tokens: 5, cache_read_input_tokens: 400_000, cache_creation_input_tokens: 100 },
      '1h',
    )
    near(usd, 0.08 + 0.0002 + 0.0008 + 0.0001)
  })
})

describe('the keep-warm rule', () => {
  test('pings once the window is within its margin', async () => {
    expect(decide(input()).act).toBe('ping')
  })

  test('waits until the margin, and says when', async () => {
    const d = decide(input({ cache: { hasCache: true, isWarm: true, expiresAt: T0 + 30 * 60_000, ttl: '1h' } }))
    expect(d.act).toBe('wait')
    expect(d.act === 'wait' ? d.dueAt : 0).toBe(T0 + 30 * 60_000 - MARGIN_MS['1h'])
  })

  test('never pings a working chat, a cold cache, a chat let go, or with keep-warm off', async () => {
    expect(decide(input({ status: 'busy' })).act).toBe('wait')
    expect(decide(input({ cache: { hasCache: true, isWarm: false, ttl: '1h' } })).act).toBe('wait')
    expect(decide(input({}, { letGo: true })).act).toBe('wait')
    expect(decide(input({}, { mode: 'off' })).act).toBe('wait')
    expect(decide(input({ priced: false })).act).toBe('wait')
  })

  test('auto leaves small chats alone; on keeps them warm', async () => {
    expect(decide(input({ restartUsd: 0.3, pingUsd: 0.001, handoffUsd: 0.002 })).act).toBe('wait')
    expect(decide(input({ restartUsd: 0.3, pingUsd: 0.001, handoffUsd: 0.002 }, { mode: 'on' })).act).toBe('ping')
  })

  test('waits a minute after any try', async () => {
    expect(decide(input({}, { lastPingAt: T0 - 10_000 })).act).toBe('wait')
    expect(decide(input({}, { lastPingAt: T0 - RETRY_MS })).act).toBe('ping')
  })

  test('lets go once another ping and a handoff would pass one restart', async () => {
    // A restart is $3.20; a ping $0.08 and a handoff $0.12 come on top of what is spent.
    expect(decide(input({}, { spentUsd: 3.05 })).act).toBe('letGo')
    expect(decide(input({}, { spentUsd: 2.95 })).act).toBe('ping')
  })

  test('a night away on Opus 5.5 costs at most one restart', async () => {
    // 400k tokens with the 1-hour cache: each ping just before the window ends.
    const tokens = 400_000
    const restart = restartUsd(OPUS, tokens, '1h')
    const ping = pingEstimateUsd(OPUS, tokens)
    const handoff = handoffEstimateUsd(OPUS, tokens)
    let k: Keeper = { ...NEW_KEEPER }
    let now = T0
    let expiresAt = T0 + TTL_MS['1h']
    let pings = 0
    let lettingGoAt = 0
    for (let step = 0; step < 100_000 && lettingGoAt === 0; step++) {
      now += 15_000
      const d = decide(
        input({
          now,
          cache: { hasCache: true, isWarm: now < expiresAt, expiresAt, ttl: '1h' },
          restartUsd: restart,
          pingUsd: ping,
          handoffUsd: handoff,
          keeper: k,
        }),
      )
      if (d.act === 'ping') {
        pings += 1
        k = { ...k, pings, spentUsd: k.spentUsd + ping, lastPingAt: now, lastGoodPingAt: now }
        expiresAt = now + TTL_MS['1h']
      } else if (d.act === 'letGo') {
        lettingGoAt = now
      }
    }
    expect(pings).toBeGreaterThan(30)
    expect(pings).toBeLessThan(45)
    expect(k.spentUsd + handoff).toBeLessThanOrEqual(restart)
    const hours = (lettingGoAt - T0) / HOUR
    expect(hours).toBeGreaterThan(30)
    expect(hours).toBeLessThan(45)
  })
})

describe('the cache as the mod sees it', () => {
  test("the engine's expiry, widened by the mod's own ping on the same model", async () => {
    const engine = { isWarm: true, expiresAt: T0 + 60_000, ttl: '1h' as const }
    expect(effectiveCache(engine, NEW_KEEPER, 'claude-opus-5-5', T0).expiresAt).toBe(T0 + 60_000)
    const pinged: Keeper = { ...NEW_KEEPER, lastGoodPingAt: T0, pingModel: 'claude-opus-5-5' }
    expect(effectiveCache(engine, pinged, 'claude-opus-5-5', T0).expiresAt).toBe(T0 + HOUR)
    expect(effectiveCache(engine, pinged, 'claude-fable-5-2', T0).expiresAt).toBe(T0 + 60_000)
  })

  test('past its expiry the cache is cold, and with no cache there is nothing', async () => {
    const engine = { isWarm: true, expiresAt: T0 - 1, ttl: '1h' as const }
    expect(effectiveCache(engine, NEW_KEEPER, 'm', T0).isWarm).toBe(false)
    expect(effectiveCache(undefined, NEW_KEEPER, 'm', T0).hasCache).toBe(false)
    expect(effectiveCache({ isWarm: false, ttl: '1h' }, NEW_KEEPER, 'm', T0).isWarm).toBe(false)
  })

  test('the guard asks only before a big cold send', async () => {
    const cold = { hasCache: true, isWarm: false, ttl: '1h' as const }
    expect(guardNeeded(cold, true, 3.2, DEFAULTS)).toBe(true)
    expect(guardNeeded(cold, true, 0.4, DEFAULTS)).toBe(false)
    expect(guardNeeded({ ...cold, isWarm: true }, true, 3.2, DEFAULTS)).toBe(false)
    expect(guardNeeded(cold, false, 3.2, DEFAULTS)).toBe(false)
    expect(guardNeeded({ ...cold, hasCache: false }, true, 3.2, DEFAULTS)).toBe(false)
  })
})

describe('words', () => {
  test('money, tokens and time read short', async () => {
    expect(fmtUsd(3.204)).toBe('$3.20')
    expect(fmtUsd(0.004)).toBe('<$0.01')
    expect(fmtUsd(240.4)).toBe('$240')
    expect(fmtTokens(412_345)).toBe('412k')
    expect(fmtTokens(1_250_000)).toBe('1.3M')
    expect(fmtLeft(52 * 60_000 + 5000)).toBe('52m')
    expect(fmtLeft(HOUR + 2 * 60_000)).toBe('1h 02m')
    expect(fmtLeft(90_000)).toBe('under 2m')
    expect(fmtLeft(-5)).toBe('expired')
  })

  test('the status line under the chat box: a green circle and Active with the time left while warm, a red one and Inactive once cold; no price', async () => {
    const snap: Snap = {
      now: T0,
      model: 'claude-opus-5-5',
      modelLabel: 'Opus 5.5',
      priced: true,
      tokens: 400_000,
      hasCache: true,
      isWarm: true,
      expiresAt: T0 + 52 * 60_000,
      ttl: '1h',
      restartUsd: 3.2,
      warmUsd: 0.08,
      pingUsd: 0.08,
      handoffUsd: 0.12,
      status: 'idle',
      missCauses: [],
      note: 'keeping warm',
    }
    const now = T0 + 18_000
    const t = statusTicker(snap, now)
    expect(t).toEqual({
      warm: `Status: ${GREEN} Active - ${CLOCK} left`,
      cold: `Status: ${RED} Inactive`,
      until: T0 + 52 * 60_000,
      live: true,
    })
    // It ticks in seconds: 51:42 left, 18 s after 52:00.
    expect(tickText(t, now)).toBe('Status: 🟢 Active - 51:42 left')
    // The moment the window closes it says Inactive, red, before any new measure.
    expect(tickText(t, T0 + 52 * 60_000)).toBe('Status: 🔴 Inactive')
    // Measured cold, or past its expiry when drawn: Inactive, with no clock.
    expect(tickText(statusTicker({ ...snap, isWarm: false }, now), now)).toBe('Status: 🔴 Inactive')
    expect(statusTicker(snap, T0 + 53 * 60_000)).toMatchObject({ live: false, until: null })
    expect(tickText(statusTicker({ ...snap, hasCache: false }, now), now)).toBe('Status: Not cached yet')
    // Active with no expiry known: no clock to show.
    expect(tickText(statusTicker({ ...snap, expiresAt: undefined }, now), now)).toBe('Status: 🟢 Active')
    // A model with no list price reads the same: the status line names no price or size.
    expect(tickText(statusTicker({ ...snap, priced: false }, now), now)).toBe('Status: 🟢 Active - 51:42 left')
  })

  test('the clock counts minutes and seconds, two digits each', async () => {
    expect(fmtClock(52 * 60_000 + 42_000)).toBe('52:42')
    expect(fmtClock(5 * 60_000 + 7_000)).toBe('05:07')
    expect(fmtClock(60 * 60_000)).toBe('60:00')
    // A part second counts up, so it reads 00:01 until it is really over.
    expect(fmtClock(400)).toBe('00:01')
    expect(fmtClock(0)).toBe('00:00')
    expect(fmtClock(-5)).toBe('00:00')
  })

  test('the band above the prompt, in his words, and its shorter forms', async () => {
    const snap: Snap = {
      now: T0,
      model: 'claude-opus-5-5',
      modelLabel: 'Opus 5.5',
      priced: true,
      tokens: 359_000,
      hasCache: true,
      isWarm: true,
      expiresAt: T0 + 52 * 60_000 + 42_000,
      ttl: '1h',
      restartUsd: 2.87,
      warmUsd: 0.07,
      pingUsd: 0.07,
      handoffUsd: 0.1,
      status: 'idle',
      missCauses: [],
      sessionUsd: 12.4,
      note: 'keeping warm',
    }
    const list = bandTickers(snap, T0)
    const later = T0 + 53 * 60_000
    const wide = fitTicker(list, 120)
    // Active: the countdown, then ctx, the rewrite cost and the session's cost. Inactive: the same with no countdown.
    expect(tickText(wide, T0)).toBe('Cache status: Active - 52:42 left | ctx 359k | rewrite = $2.87 | session $12.40')
    expect(tickText(wide, later)).toBe('Cache status: Inactive | ctx 359k | rewrite = $2.87 | session $12.40')
    // The phone draws no clock module: minutes there.
    expect(tickText(wide, T0, true)).toBe('Cache status: Active - 53 min left | ctx 359k | rewrite = $2.87 | session $12.40')
    // Narrower, "Cache status" goes first, then the session, then ctx; the shortest always comes back.
    expect(tickText(fitTicker(list, 70), T0)).toBe('Active - 52:42 left | ctx 359k | rewrite = $2.87 | session $12.40')
    expect(tickText(fitTicker(list, 50), T0)).toBe('Active - 52:42 left | ctx 359k | rewrite = $2.87')
    expect(tickText(fitTicker(list, 50), later)).toBe('Inactive | ctx 359k | rewrite = $2.87')
    expect(tickText(fitTicker(list, 40), T0)).toBe('Active - 52:42 left | rewrite = $2.87')
    expect(tickText(fitTicker(list, 40), later)).toBe('Inactive | rewrite = $2.87')
    expect(tickText(fitTicker(list, 5), T0)).toBe('Active 52:42')
    expect(tickText(fitTicker(list, 5), later)).toBe('Inactive | $2.87')
    // No session cost known yet: that part is left out, not shown as $0.
    const noSession = fitTicker(bandTickers({ ...snap, sessionUsd: undefined }, T0), 120)
    expect(tickText(noSession, T0)).toBe('Cache status: Active - 52:42 left | ctx 359k | rewrite = $2.87')
    // A model with no list price: ctx and the session, and no rewrite cost.
    const unpriced = fitTicker(bandTickers({ ...snap, priced: false }, T0), 120)
    expect(tickText(unpriced, T0)).toBe('Cache status: Active - 52:42 left | ctx 359k | session $12.40')
    expect(tickText(unpriced, later)).toBe('Cache status: Inactive | ctx 359k | session $12.40')
    expect(tickText(fitTicker(bandTickers({ ...snap, priced: false }, T0), 5), later)).toBe('Inactive')
    expect(tickText(fitTicker(bandTickers({ ...snap, hasCache: false }, T0), 120), T0)).toBe('Cache status: nothing cached yet')
    // None of the old words is left, and no two forms are the same.
    for (const t of list) {
      expect(`${t.warm} ${t.cold}`).not.toMatch(/Warm|Cold|Cached|Restart/)
    }
    expect(new Set(list.map(t => `${t.warm}|${t.cold}`)).size).toBe(list.length)
  })

  test('the word the band draws bold is cut out of its line: Active or Inactive', async () => {
    expect(strongParts('Cache status: Active - 52:42 left')).toEqual(['Cache status: ', 'Active', ' - 52:42 left'])
    expect(strongParts('Cache status: Inactive | rewrite = $2.87')).toEqual(['Cache status: ', 'Inactive', ' | rewrite = $2.87'])
    expect(strongParts('Active 52:42')).toEqual(['', 'Active', ' 52:42'])
    expect(strongParts('Cache status: nothing cached yet')).toEqual(['Cache status: nothing cached yet', '', ''])
  })

  test('labels, file names and modes', async () => {
    expect(labelFor('C:\\Tools\\my-app', 'Can you build me a Claude mod?')).toBe(
      'my-app · Can you build me a Claude mod?',
    )
    expect(labelFor('/home/me/proj', undefined)).toBe('proj')
    expect(labelFor('C:\\x', 'a'.repeat(80)).length).toBe('x · '.length + 48)
    const name = handoffName(new Date(2026, 11, 9, 17, 5).getTime(), 'C:\\Tools\\my-app')
    expect(name).toBe('2026-12-09-1705-my-app.md')
    expect(parseMode(' On ')).toBe('on')
    expect(parseMode('maybe')).toBe(undefined)
  })

  test('a tool call shows the file or command it touched', async () => {
    expect(toolLabel('Read', { file_path: 'C:/work/app.ts', limit: 20 })).toBe('Read C:/work/app.ts')
    expect(toolLabel('Bash', { command: 'npm test', description: 'Run the tests' })).toBe('Bash Run the tests')
    expect(toolLabel('Bash', { command: 'npm   test\n  --watch' })).toBe('Bash npm test --watch')
    expect(toolLabel('TodoWrite', { todos: [] })).toBe('TodoWrite')
    expect(toolLabel('Grep', { pattern: 'x'.repeat(150) }).length).toBe('Grep '.length + 100)
  })

  test('a handoff points to the whole transcript when there is one', async () => {
    const base = { label: 'L', cwd: 'C:/work', model: 'Opus 5.5', now: 0, brief: 'Goal: x', how: 'from the warm cache' }
    expect(handoffDoc({ ...base, transcript: 'C:/t.jsonl' })).toContain('The whole conversation is in `C:/t.jsonl`')
    expect(handoffDoc(base)).not.toContain('whole conversation')
    // A chain: each handoff names the one before it; and it says when secrets were taken out.
    expect(handoffDoc({ ...base, previous: 'C:/h/1.md' })).toContain('The handoff before this one: `C:/h/1.md`.')
    expect(handoffDoc({ ...base, removed: 2 })).toContain('2 things that looked like a key or password were taken out.')
    expect(handoffDoc(base)).not.toMatch(/before this one|taken out/)
  })

  test('the transcript keeps the newest messages that fit', async () => {
    const lines = [
      { role: 'user' as const, text: 'first '.repeat(50) },
      { role: 'assistant' as const, text: 'middle', tools: ['Bash'] },
      { role: 'user' as const, text: 'last' },
    ]
    const all = transcriptText(lines, 10_000)
    expect(all.startsWith('USER: first')).toBe(true)
    expect(all.includes('CLAUDE: [tools: Bash] middle')).toBe(true)
    const short = transcriptText(lines, 60)
    expect(short.includes('first')).toBe(false)
    expect(short.endsWith('USER: last')).toBe(true)
  })
})

describe('the size of a cold restart', () => {
  test('never more than the chat holds, though the engine sums every pass of a reply', async () => {
    // Seen live: a reply that called the advisor read the whole chat twice.
    expect(restartTokens(629_158, 315_170)).toBe(315_170)
    expect(restartTokens(293_798, 293_798)).toBe(293_798)
    expect(restartTokens(280_000, 300_000)).toBe(280_000)
    expect(restartTokens(undefined, 300_000)).toBe(300_000)
    expect(restartTokens(250_000, undefined)).toBe(250_000)
    expect(restartTokens(250_000, 0)).toBe(250_000)
    expect(restartTokens(undefined, undefined)).toBe(0)
  })
})

describe('the Keep warm dropdown', () => {
  test('its options are the three modes, in order, each a value /cache-warm takes', async () => {
    expect(WARM_OPTIONS).toEqual([
      { value: 'auto', label: 'Auto' },
      { value: 'on', label: 'On' },
      { value: 'off', label: 'Off' },
    ])
    for (const o of WARM_OPTIONS) {
      expect(parseMode(o.value)).toBe(o.value)
    }
    // The mode a new chat starts in is one of them, so the dropdown always has a pick to show.
    expect(WARM_OPTIONS.map(o => o.value)).toContain(NEW_KEEPER.mode)
  })
})

describe('the handoff brief', () => {
  test('the ask names every heading, in order', async () => {
    let at = -1
    for (const h of HANDOFF_HEADINGS) {
      const i = HANDOFF_ASK.indexOf(h)
      expect(i).toBeGreaterThan(at)
      at = i
    }
  })

  test('a heading counts only as a heading line of its own, any level or case', async () => {
    const all = HANDOFF_HEADINGS.map(h => `## ${h}\nsome text`).join('\n\n')
    expect(missingHeadings(all)).toEqual([])
    expect(missingHeadings(all.replace('## Goal', '### GOAL ###'))).toEqual([])
    expect(missingHeadings(all.replace('## Next steps', 'Next steps'))).toEqual(['Next steps'])
    expect(missingHeadings(all.replace('## Goal\n', '## The goal\n'))).toEqual(['Goal'])
    expect(missingHeadings('')).toEqual([...HANDOFF_HEADINGS])
  })

  // The samples are put together as the test runs, so this file holds nothing a key scanner would flag.
  const SAMPLES: [string, string][] = [
    ['an Anthropic API key', 'sk-' + 'ant-api03-' + 'x7Kq'.repeat(8)],
    ['a GitHub token', 'gh' + 'p_' + 'A1b2'.repeat(10)],
    ['an AWS access key', 'AK' + 'IA' + 'ABCDEFGHIJKLMNOP'],
    ['a Stripe key', 'sk' + '_live_' + 'Zz09'.repeat(7)],
    ['a Supabase secret key', 'sb' + '_secret_' + 'q'.repeat(24)],
    ['a signed token (JWT)', 'ey' + 'JhbGciOiJIUzI1.' + 'ey' + 'JzdWIiOiIxMjM0.' + 'abcdefghijkl'],
    ['a password in an address', 'postgres://admin:' + 'hunter2' + 'x@db.example.test/app'],
    ['a bearer token', 'Authorization: Bearer ' + 'abcDEF123'.repeat(3)],
    ['a key or password in a setting', 'API_KEY = "' + 'abc123def456ghi' + '"'],
    ['a private key', '-----BEGIN ' + 'PRIVATE KEY-----\nMIIEv\n-----END ' + 'PRIVATE KEY-----'],
  ]

  test('each kind of secret is found, by its name and line', async () => {
    for (const [kind, secret] of SAMPLES) {
      expect(scanSecrets(`## Goal\nship it\n${secret}\n`)).toEqual([{ kind, line: 3 }])
    }
  })

  test('ordinary working notes pass', async () => {
    const prose = [
      '## Decisions and why',
      'The key is in C:/Tools/app-signing (never opened). Set the token with `gh auth login`.',
      'Run `py -m mytool build "D:/Projects/A/job" --min 30 --max 45`; the password prompt is his.',
      'https://github.com/example/mytool-releases and http://192.168.1.20:8765 are the places.',
      'task_api_key_rotation is a branch name; SECRET_NAME=MYTOOL_UPDATE_KEY names a variable.',
      'sk-short and AKIA-not-a-key and eyJ alone are fine.',
    ].join('\n')
    expect(scanSecrets(prose)).toEqual([])
  })

  test('a redacted brief keeps everything else and names what went', async () => {
    const secret = SAMPLES[0]?.[1] ?? ''
    const r = redactSecrets(`## Goal\nuse ${secret} here\n`)
    expect(r.text).toBe('## Goal\nuse [removed: an Anthropic API key] here\n')
    expect(r.hits).toEqual([{ kind: 'an Anthropic API key', line: 2 }])
    expect(redactSecrets('nothing to see').text).toBe('nothing to see')
    // Two overlapping patterns count once.
    expect(redactSecrets('token = "' + secret + '"').hits.length).toBe(1)
  })
})
