// The cold-send guard, through the mod's own prompt.submit hook, against a
// stand-in engine: the only code in the mod that can hold a message a person
// sent, so each way out of it is tested here.
import { describe, expect, mock, test } from 'claude-code/testing'
import type { On, PromptOrigin } from 'claude-code'

const NOW = 1_800_000_000_000
const OPUS = 'claude-opus-5-5'
const TOKENS = 300_000
const SESSION = 'session-1'

/** The card's answer: a label, words typed under Other, or no answer (refused, or left up). */
type Ask = 'Send' | 'Cancel' | 'Hand off instead' | 'refuse' | 'hang' | { typed: string }

type World = { warm: boolean; model: string; ask: Ask; attended: boolean; brief?: string }

type Seen = { asked: string[]; logged: string[]; written: { path: string; text: string }[]; sent: string[] }

function usage(w: World) {
  return {
    startedAt: NOW - 3_600_000,
    context: { tokens: TOKENS, window: 1_000_000, percent: 30 },
    rateLimits: [],
    promptCache: w.warm
      ? { isWarm: true, expiresAt: NOW + 30 * 60_000, ttl: '1h' as const, recacheTokens: TOKENS }
      : { isWarm: false, expiresAt: NOW - 60_000, ttl: '1h' as const, recacheTokens: TOKENS },
  }
}

/** The engine beneath the mod, as the world `w` says (read at each call, so a test can change it). */
function engine(on: On, w: World, stored: Record<string, unknown> = {}) {
  const clock = mock.clock(on, { now: NOW })
  mock.store(on, { [`on:${SESSION}`]: true, ...stored })
  mock.env(
    on,
    w.attended ? { CLAUDE_CODE_SESSION_ATTENDED: '1', USERPROFILE: 'C:\\Users\\test' } : { USERPROFILE: 'C:\\Users\\test' },
  )
  const seen: Seen = { asked: [], logged: [], written: [], sent: [] }
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.id', () => ({ value: SESSION }))
  on('session.info', () => ({ value: { transcriptPath: '', state: { status: 'idle' as const } } }))
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('tool.register', (_, e) => ({ value: { tool: e.name } }))
  on('session.usage', () => ({ value: usage(w) }))
  on('session.model', () => ({ value: w.model }))
  on('session.surfaces', () => ({ value: [] }))
  on('session.measure', (_, e) => ({ changed: e.changed }))
  on('ui.status', () => ({ value: undefined }))
  on('ui.toast', () => ({ value: undefined }))
  on('ui.log', (_, e) => {
    seen.logged.push(e.text)
    return { value: undefined }
  })
  on('tool.call', { tool: 'AskUserQuestion' }, async (_, e) => {
    const q = e.questions[0]
    if (q === undefined) {
      return { deny: 'no question' }
    }
    seen.asked.push(q.question)
    if (w.ask === 'refuse') {
      return { deny: 'The card was closed.' }
    }
    if (w.ask === 'hang') {
      // Nobody answers: the card stays up for ten minutes.
      await clock.sleep(10 * 60_000)
      return { deny: 'The card was closed.' }
    }
    const label = typeof w.ask === 'object' ? w.ask.typed : w.ask === 'Send' ? (q.options[0]?.label ?? 'Send') : w.ask
    return { result: { questions: e.questions, answers: { [q.question]: label } } }
  })
  on('session.messages', () => ({
    value: [
      { role: 'user' as const, text: 'Build the cache keeper.', toolUses: [] },
      { role: 'assistant' as const, text: 'Built it and tested it.', toolUses: [] },
    ],
  }))
  on('model.complete', () => ({
    value: {
      isAnswered: true as const,
      text: w.brief ?? 'Goal: build the cache keeper.',
      usage: { input_tokens: 2000, output_tokens: 300, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
    },
  }))
  // As the engine does: a write with ifVersion 0 is refused while the file is there.
  const files = new Set<string>()
  on('fs.write', (_, e) => {
    if (e.ifVersion === 0 && files.has(e.path)) {
      return { value: { isSet: false, version: 1 } }
    }
    files.add(e.path)
    seen.written.push({ path: e.path, text: e.text })
    return { value: { isSet: true, version: 1 } }
  })
  on('prompt.submit', (_, e) => {
    seen.sent.push(e.text)
    return { text: e.text }
  })
  return { clock, seen }
}

function world(over: Partial<World> = {}): World {
  return { warm: false, model: OPUS, ask: 'Send', attended: true, ...over }
}

type Body = Parameters<typeof test>[1]
type Engine = Parameters<Extract<Body, (...a: never[]) => unknown>>[0]

/** The session starts, as it does when the chat opens; the mod starts with it. */
async function open($: Engine): Promise<void> {
  await $.session.start({ cwd: 'C:/work/project', surface: null, isInteractive: false })
}

/** A prompt as the engine raises it: typed at the prompt unless another origin is given. */
function say($: Engine, text: string, origin: PromptOrigin = { kind: 'composer' }) {
  return $.prompt.submit({ text, origin, wait: true })
}

describe('the cold-send guard', () => {
  test('a warm cache sends without asking', async ($, on) => {
    const { seen } = engine(on, world({ warm: true, ask: 'Cancel' }))
    await open($)
    expect((await say($, 'warm words')).text).toBe('warm words')
    expect(seen.asked.length).toBe(0)
    expect(seen.sent).toEqual(['warm words'])
  })

  test('Send lets the message go', async ($, on) => {
    const { seen } = engine(on, world({ ask: 'Send' }))
    await open($)
    expect((await say($, 'send words')).text).toBe('send words')
    expect(seen.asked.length).toBe(1)
    expect(seen.asked[0]).toMatch(/cold/)
    expect(seen.asked[0]).toMatch(/\$2\.40/)
    expect(seen.logged).toEqual([])
  })

  test('Cancel holds the message once; the same words within a minute go', async ($, on) => {
    const { clock, seen } = engine(on, world({ ask: 'Cancel' }))
    await open($)
    const held = await say($, 'cancel words')
    expect(held.drop).toMatch(/^Not sent/)
    expect(seen.sent).toEqual([])
    expect(seen.logged.some(l => /^Not sent/.test(l))).toBe(true)
    await clock.advance(30_000)
    expect((await say($, 'cancel words')).text).toBe('cancel words')
    expect(seen.asked.length).toBe(1)
  })

  test('after a Cancel, other words are asked about again', async ($, on) => {
    const { seen } = engine(on, world({ ask: 'Cancel' }))
    await open($)
    expect((await say($, 'first words')).drop).toMatch(/^Not sent/)
    expect((await say($, 'other words')).drop).toMatch(/^Not sent/)
    expect(seen.asked.length).toBe(2)
  })

  test('the same words after more than a minute are asked about again', async ($, on) => {
    const { clock, seen } = engine(on, world({ ask: 'Cancel' }))
    await open($)
    expect((await say($, 'late words')).drop).toMatch(/^Not sent/)
    await clock.advance(61_000)
    expect((await say($, 'late words')).drop).toMatch(/^Not sent/)
    expect(seen.asked.length).toBe(2)
  })

  test("a card that can't be shown, or is closed, lets the message go with a note", async ($, on) => {
    const { seen } = engine(on, world({ ask: 'refuse' }))
    await open($)
    expect((await say($, 'refused words')).text).toBe('refused words')
    expect(seen.asked.length).toBe(1)
    expect(seen.logged.some(l => /couldn't be shown or was closed, so your message went/.test(l))).toBe(true)
  })

  test('a card nobody answers lets the message go after three minutes', async ($, on) => {
    const { clock, seen } = engine(on, world({ ask: 'hang' }))
    await open($)
    let settled = false
    const verdict = say($, 'unanswered words').then(v => {
      settled = true
      return v
    })
    await clock.advance(2 * 60_000)
    expect(settled).toBe(false)
    await clock.advance(60_000)
    expect((await verdict).text).toBe('unanswered words')
    expect(seen.logged.some(l => /no answer in three minutes/i.test(l))).toBe(true)
    await clock.advance(10 * 60_000)
  })

  test('with nobody at the chat it never asks and never holds', async ($, on) => {
    const { seen } = engine(on, world({ attended: false, ask: 'Cancel' }))
    await open($)
    expect((await say($, 'headless words')).text).toBe('headless words')
    expect(seen.asked.length).toBe(0)
  })

  test('a prompt from a plugin, a background task or a schedule is never asked about', async ($, on) => {
    const { seen } = engine(on, world({ ask: 'Cancel' }))
    await open($)
    expect((await say($, 'plugin words', { kind: 'plugin', name: 'other' })).text).toBe('plugin words')
    expect((await say($, 'task words', { kind: 'task-notification' })).text).toBe('task words')
    expect((await say($, 'timer words', { kind: 'scheduled-trigger' })).text).toBe('timer words')
    expect(seen.asked.length).toBe(0)
  })

  test('words from the phone are asked about like typed ones', async ($, on) => {
    const { seen } = engine(on, world({ ask: 'Cancel' }))
    await open($)
    expect((await say($, 'phone words', { kind: 'bridge' })).drop).toMatch(/^Not sent/)
    expect(seen.asked.length).toBe(1)
  })

  test('Hand off instead saves a handoff with the message at its end, and holds the message', async ($, on) => {
    const { seen } = engine(on, world({ ask: 'Hand off instead' }))
    await open($)
    const held = await say($, 'please carry on with the tests')
    expect(held.drop).toMatch(/^Not sent\. Handoff saved to C:\/Users\/test\/\.claude\/cache-keeper\/handoffs\//)
    expect(seen.sent).toEqual([])
    expect(seen.written.length).toBe(1)
    const doc = seen.written[0]?.text ?? ''
    expect(doc).toContain('Goal: build the cache keeper.')
    expect(doc.indexOf('please carry on with the tests')).toBeGreaterThan(doc.indexOf('Goal: build the cache keeper.'))
  })

  test('a handoff the mod writes has anything like a key taken out, and says so', async ($, on) => {
    // Put together as the test runs, so this file holds nothing a key scanner would flag.
    const secret = 'gh' + 'p_' + 'A1b2'.repeat(10)
    const { seen } = engine(on, world({ ask: 'Hand off instead', brief: `## Goal\nShip it. The token was ${secret} until today.` }))
    await open($)
    await say($, 'carry on')
    const doc = seen.written[0]?.text ?? ''
    expect(doc).not.toContain(secret)
    expect(doc).toContain('The token was [removed: a GitHub token] until today.')
    expect(doc).toContain('1 thing that looked like a key or password was taken out.')
  })

  test('a second handoff takes the next free name and links the first', async ($, on) => {
    const { seen } = engine(on, world({ ask: 'Hand off instead' }))
    await open($)
    await say($, 'first')
    await say($, 'second')
    // The engine hands the writer the path in Windows' own form; the mod writes it with forward slashes.
    const [a, b] = seen.written.map(w => ({ path: w.path.replace(/\\/g, '/'), text: w.text }))
    expect(b?.path).toBe((a?.path ?? '').replace(/\.md$/, '-2.md'))
    expect(b?.text).toContain(`The handoff before this one: \`${a?.path}\`.`)
  })

  test('words typed under Other are read by their first word', async ($, on) => {
    const w = world({ ask: { typed: 'send it anyway' } })
    const { seen } = engine(on, w)
    await open($)
    expect((await say($, 'typed send words')).text).toBe('typed send words')
    w.ask = { typed: 'no, wait' }
    expect((await say($, 'typed other words')).drop).toMatch(/^Not sent/)
    expect(seen.asked.length).toBe(2)
  })

  test("a switch to another model counts as cold, though the engine's cache is warm", async ($, on) => {
    const w = world({ warm: true, model: 'claude-fable-5-2', ask: 'Send' })
    const { seen } = engine(on, w)
    await open($)
    // A request on Fable 5.2 writes the cache: the mod notes the model.
    await $.session.measure({ ...usage(w), changed: ['promptCache'] })
    expect((await say($, 'same model words')).text).toBe('same model words')
    expect(seen.asked.length).toBe(0)
    // He switches to Opus 5.5: the cache Fable wrote is no use to it.
    w.model = OPUS
    expect((await say($, 'switched words')).text).toBe('switched words')
    expect(seen.asked.length).toBe(1)
    expect(seen.asked[0]).toMatch(/model changed/)
  })
})
