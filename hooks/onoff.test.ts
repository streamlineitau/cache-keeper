// The per-chat switch, /cache-keeper-on and /cache-keeper-off: a chat that is
// off is never pinged and never asked about a cold send, whatever its cache; a
// chat from before the switch keeps running. The board is gone: no chat keeps
// a row for it in the shared store.
import { describe, expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

const NOW = 1_800_000_000_000
const SESSION = 'session-1'
const TOKENS = 300_000

type Body = Parameters<typeof test>[1]
type Engine = Parameters<Extract<Body, (...a: never[]) => unknown>>[0]

type World = { warm: boolean }

/** A 300k-token Opus 5.5 chat, warm for 30 more minutes or already cold. */
function engine(on: On, w: World, stored: Record<string, unknown>) {
  const clock = mock.clock(on, { now: NOW })
  // The plugin's store, kept here so a test can read what the mod wrote.
  const kept = new Map<string, unknown>(Object.entries(stored))
  on('store.get', (_, e) => ({ value: kept.get(e.key) }))
  on('store.set', (_, e) => {
    kept.set(e.key, e.value)
    return { value: { isSet: true, version: 1 } }
  })
  on('store.delete', (_, e) => ({ value: { isDeleted: kept.delete(e.key), version: 1 } }))
  on('store.keys', () => ({ value: [...kept.keys()] }))
  mock.env(on, { CLAUDE_CODE_SESSION_ATTENDED: '1', USERPROFILE: 'C:\\Users\\test' })
  const seen = { forks: 0, asked: 0, statuses: [] as (string | undefined)[] }
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.id', () => ({ value: SESSION }))
  on('session.info', () => ({ value: { transcriptPath: '', state: { status: 'idle' as const } } }))
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('tool.register', (_, e) => ({ value: { tool: e.name } }))
  on('session.usage', () => ({
    value: {
      startedAt: NOW - 3_600_000,
      context: { tokens: TOKENS, window: 1_000_000, percent: 30 },
      rateLimits: [],
      promptCache: w.warm
        ? { isWarm: true, expiresAt: NOW + 30 * 60_000, ttl: '1h' as const, recacheTokens: TOKENS }
        : { isWarm: false, expiresAt: NOW - 60_000, ttl: '1h' as const, recacheTokens: TOKENS },
    },
  }))
  on('session.model', () => ({ value: 'claude-opus-5-5' }))
  // Nobody attached: these tests are about the switch, and the status line's seconds stay still.
  on('session.surfaces', () => ({ value: [] }))
  on('session.messages', () => ({ value: [{ role: 'user' as const, text: 'Build the cache keeper.', toolUses: [] }] }))
  on('model.fork', () => {
    seen.forks += 1
    return {
      value: {
        isAnswered: true as const,
        text: 'ok',
        usage: { input_tokens: 10, output_tokens: 2, cache_read_input_tokens: TOKENS, cache_creation_input_tokens: 0 },
      },
    }
  })
  on('tool.call', { tool: 'AskUserQuestion' }, (_, e) => {
    seen.asked += 1
    const q = e.questions[0]
    return { result: { questions: e.questions, answers: q ? { [q.question]: q.options[0]?.label ?? 'Send' } : {} } }
  })
  on('ui.status', (_, e) => {
    seen.statuses.push(e.text)
    return { value: undefined }
  })
  on('ui.log', () => ({ value: undefined }))
  on('ui.toast', () => ({ value: undefined }))
  on('prompt.submit', (_, e) => ({ text: e.text }))
  return { clock, seen, kept }
}

async function open($: Engine, clock: { settle: () => Promise<void> }): Promise<void> {
  await $.session.start({ cwd: 'C:/work/project', surface: 'desktop', isInteractive: true })
  await clock.settle()
}

/** A command he typed at the prompt. */
function typed($: Engine, command: string) {
  return $.command.run({ command, args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 100 } })
}

const BOARD_ROW = { id: SESSION, label: 'project', cwd: 'C:/work/project', updatedAt: NOW - 60_000 }

describe('the switch for each chat', () => {
  test('a new chat is off: no ping when one would be due, no status line', async ($, on) => {
    const { clock, seen, kept } = engine(on, { warm: true }, {})
    await open($, clock)
    // 27 minutes on, a chat that was on would have pinged at 26.
    await clock.advance(27 * 60_000)
    expect(seen.forks).toBe(0)
    expect(kept.get(`on:${SESSION}`)).toBe(false)
    expect(seen.statuses.filter(s => s !== undefined)).toEqual([])
  })

  test('the same chat turned on pings before its window closes, and keeps no board row', async ($, on) => {
    const { clock, seen, kept } = engine(on, { warm: true }, {})
    await open($, clock)
    expect((await typed($, 'cache-keeper-on')).text).toMatch(/^Cache-Keeper is on in this chat/)
    await clock.advance(27 * 60_000)
    expect(seen.forks).toBeGreaterThan(0)
    expect([...kept.keys()].filter(key => /^(chat|ctl):/.test(key))).toEqual([])
    expect(kept.get(`on:${SESSION}`)).toBe(true)
  })

  test('a chat an older build kept a board row for stays on, and the row goes', async ($, on) => {
    const { clock, seen, kept } = engine(on, { warm: true }, { [`chat:${SESSION}`]: BOARD_ROW })
    await open($, clock)
    expect(kept.get(`on:${SESSION}`)).toBe(true)
    expect(kept.get(`chat:${SESSION}`)).toBeUndefined()
    await clock.advance(27 * 60_000)
    expect(seen.forks).toBeGreaterThan(0)
  })

  test('the stored switch beats an old board row', async ($, on) => {
    const { clock, seen, kept } = engine(on, { warm: true }, { [`chat:${SESSION}`]: BOARD_ROW, [`on:${SESSION}`]: false })
    await open($, clock)
    await clock.advance(27 * 60_000)
    expect(seen.forks).toBe(0)
  })

  test('turned off: its status line goes, and a cold send is never asked about', async ($, on) => {
    const { clock, seen, kept } = engine(on, { warm: false }, { [`on:${SESSION}`]: true })
    await open($, clock)
    expect(seen.statuses[seen.statuses.length - 1]).toBe('Status: 🔴 Inactive')
    expect((await typed($, 'cache-keeper-off')).text).toMatch(/^Cache-Keeper is off in this chat/)
    expect(seen.statuses[seen.statuses.length - 1]).toBeUndefined()
    expect((await $.prompt.submit({ text: 'cold words', origin: { kind: 'composer' }, wait: true })).text).toBe('cold words')
    expect(seen.asked).toBe(0)
    expect((await typed($, 'cache')).text).toMatch(/is off in this chat/)
  })
})
