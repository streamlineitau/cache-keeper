// What the mod draws above the prompt, and the status beside the model, on
// the desktop app's surface, a terminal's, VS Code's and a phone's, from the
// state its own timer writes.
import { describe, expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

const NOW = 1_800_000_000_000
const SESSION = 'session-1'
const TOKENS = 300_000

type Body = Parameters<typeof test>[1]
type Engine = Parameters<Extract<Body, (...a: never[]) => unknown>>[0]

/**
 * A warm Opus 5.5 chat of 300k tokens, 30 minutes left on a 1-hour cache, a
 * person at the desktop app; turned on with /cache-keeper-on unless `stored` says otherwise.
 */
function engine(
  on: On,
  stored: Record<string, unknown> = { [`on:${SESSION}`]: true },
  surfaces: ('desktop' | 'terminal' | 'mobile' | 'vscode')[] = ['desktop'],
  recache = TOKENS,
) {
  const clock = mock.clock(on, { now: NOW })
  mock.store(on, stored)
  mock.env(on, { CLAUDE_CODE_SESSION_ATTENDED: '1', USERPROFILE: 'C:\\Users\\test' })
  const toasts: string[] = []
  const statuses: (string | undefined)[] = []
  const opened: string[] = []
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
      promptCache: { isWarm: true, expiresAt: NOW + 30 * 60_000, ttl: '1h' as const, recacheTokens: recache },
      cost: { usd: 12.4 },
    },
  }))
  on('session.model', () => ({ value: 'claude-opus-5-5' }))
  on('session.surfaces', () => ({ value: surfaces }))
  on('session.attach', (_, e) => ({ clientId: e.clientId }))
  on('session.detach', (_, e) => ({ clientId: e.clientId }))
  on('session.messages', () => ({ value: [{ role: 'user' as const, text: 'Build the cache keeper.', toolUses: [] }] }))
  on('ui.status', (_, e) => {
    statuses.push(e.text)
    return { value: undefined }
  })
  on('ui.log', () => ({ value: undefined }))
  on('ui.toast', (_, e) => {
    toasts.push(e.text)
    return { value: undefined }
  })
  on('ui.open', (_, e) => {
    opened.push(e.id)
    return { value: { isPlaced: true } }
  })
  return { clock, toasts, statuses, opened }
}

/** The chat opens: the mod starts, and its first tick measures the cache. */
async function open($: Engine, clock: { settle: () => Promise<void> }): Promise<void> {
  await $.session.start({ cwd: 'C:/work/project', surface: 'desktop', isInteractive: true })
  await clock.settle()
}

const ABOVE = {
  plugin: 'cache-keeper',
  component: 'AbovePrompt',
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: false,
    maxRows: 3,
    bodyColumns: 100,
    scroll: { offset: 0, bodyRows: 3 },
    view: {},
  },
} as const

/** What an element shows, the words of the Texts inside it too, in the order drawn. */
function words(el: { children: unknown[] } | undefined): string {
  const walk = (n: unknown): string => {
    if (typeof n === 'string') {
      return n
    }
    const kids = n !== null && typeof n === 'object' ? (n as { children?: unknown }).children : undefined
    return Array.isArray(kids) ? kids.map(walk).join('') : ''
  }
  return el === undefined ? '' : el.children.map(walk).join('')
}

const MODES = [
  { value: 'auto', label: 'Auto' },
  { value: 'on', label: 'On' },
  { value: 'off', label: 'Off' },
]

describe('what the mod draws', () => {
  test('the status beside the model counts down each second with a green circle, and turns red as the window closes', async ($, on) => {
    const { clock, statuses } = engine(on)
    await open($, clock)
    expect(statuses[statuses.length - 1]).toBe('Status: 🟢 Active - 30:00 left')
    await clock.advance(1000)
    expect(statuses[statuses.length - 1]).toBe('Status: 🟢 Active - 29:59 left')
    await clock.advance(30 * 60_000)
    expect(statuses[statuses.length - 1]).toBe('Status: 🔴 Inactive')
    // No price under the chat box: the bar above the prompt has it.
    expect(statuses.filter(t => t?.includes('$'))).toEqual([])
  })

  test('after a reply that read the chat twice, the price is still one restart of the chat', async ($, on) => {
    // Seen live: a reply that called the advisor, and the engine's figure for a restart doubled until the next reply.
    const { clock, statuses } = engine(on, undefined, undefined, 2 * TOKENS)
    await open($, clock)
    expect(statuses[statuses.length - 1]).toBe('Status: 🟢 Active - 30:00 left')
    const ui = await $.ui.mount({ ...ABOVE, surface: 'desktop' })
    await ui.advance(30 * 60_000)
    expect(words(await ui.find({ type: 'Text', in: 'band' }))).toBe('Cache status: Inactive | ctx 300k | rewrite = $2.40 | session $12.40')
    await ui.unmount()
  })

  test('with no screen reported attached, a desktop that draws the bar still gets the seconds', async ($, on) => {
    const { clock, statuses } = engine(on, undefined, [])
    await open($, clock)
    expect(statuses[statuses.length - 1]).toBe('Status: 🟢 Active - 30:00 left')
    // Nobody known to be looking: it moves only at the mod's 15-second checks.
    await clock.advance(1000)
    expect(statuses[statuses.length - 1]).toBe('Status: 🟢 Active - 30:00 left')
    const band = await $.ui.mount({ ...ABOVE, surface: 'desktop' })
    await clock.advance(15_000)
    const at = statuses[statuses.length - 1]
    await clock.advance(1000)
    expect(statuses[statuses.length - 1]).not.toBe(at)
    expect(statuses[statuses.length - 1]).toMatch(/^Status: 🟢 Active - 29:4\d left$/)
    await band.unmount()
  })

  test('the bar above the prompt: the countdown, ctx, the rewrite cost and the session cost; Inactive drops the countdown', async ($, on) => {
    const { clock } = engine(on)
    await open($, clock)
    const phone = await $.ui.mount({ ...ABOVE, surface: 'mobile' })
    expect(words(await phone.find({ type: 'Text' }))).toBe('Cache status: Active - 30 min left | ctx 300k | rewrite = $2.40 | session $12.40 ')
    await phone.unmount()
    const ui = await $.ui.mount({ ...ABOVE, surface: 'desktop' })
    const bar = async () => words(await ui.find({ type: 'Text', in: 'band' }))
    expect(await bar()).toBe('Cache status: Active - 30:00 left | ctx 300k | rewrite = $2.40 | session $12.40')
    await ui.advance(1000)
    expect(await bar()).toBe('Cache status: Active - 29:59 left | ctx 300k | rewrite = $2.40 | session $12.40')
    await ui.advance(30 * 60_000)
    expect(await bar()).toBe('Cache status: Inactive | ctx 300k | rewrite = $2.40 | session $12.40')
    await ui.unmount()
  })

  test('Active is drawn bold and green on the bar, Inactive bold and red, and neither dimmed as the words around them are', async ($, on) => {
    const { clock } = engine(on)
    await open($, clock)
    const phone = await $.ui.mount({ ...ABOVE, surface: 'mobile' })
    expect((await phone.find({ type: 'Text', text: /^Active$/ }))?.props).toMatchObject({ weight: 'bold', dimColor: false, color: 'success' })
    await phone.unmount()
    const ui = await $.ui.mount({ ...ABOVE, surface: 'desktop' })
    expect((await ui.find({ type: 'Text', in: 'band' }))?.props.dimColor).toBe(true)
    expect((await ui.find({ type: 'Text', text: /^Active$/, in: 'band' }))?.props).toMatchObject({ weight: 'bold', dimColor: false, color: 'success' })
    await ui.advance(30 * 60_000 + 1000)
    expect(await ui.find({ type: 'Text', text: /^Active$/, in: 'band' })).toBeUndefined()
    expect((await ui.find({ type: 'Text', text: /^Inactive$/, in: 'band' }))?.props).toMatchObject({ weight: 'bold', dimColor: false, color: 'error' })
    await ui.unmount()
  })

  test('a narrow bar shortens its words, so they and the dropdown both fit', async ($, on) => {
    const { clock } = engine(on)
    await open($, clock)
    // 14 cells are the dropdown's: 60 across leaves 46 for the words, so "Cache status", the session and ctx go.
    const ui = await $.ui.mount({ ...ABOVE, surface: 'desktop', props: { ...ABOVE.props, bodyColumns: 60 } })
    expect(words(await ui.find({ type: 'Text', in: 'band' }))).toBe('Active - 30:00 left | rewrite = $2.40')
    expect(await ui.find({ key: 'warm' })).toBeDefined()
    await ui.unmount()
  })

  test("the bar's one control is the app's own dropdown, on every screen: no label, with Auto, On and Off", async ($, on) => {
    const { clock } = engine(on)
    await open($, clock)
    for (const surface of ['desktop', 'terminal', 'vscode', 'mobile'] as const) {
      const ui = await $.ui.mount({ ...ABOVE, surface })
      const warm = await ui.find({ key: 'warm' })
      expect(warm?.type).toBe('Select')
      expect(warm?.props.label).toBeUndefined()
      expect(warm?.props.options).toEqual(MODES)
      // A new chat keeps warm on auto: that is the one shown as picked.
      expect(warm?.props.value).toBe('auto')
      // No Options button, and no box of the mod's own drawing: the menu is the app's.
      expect(await ui.find({ type: 'Button' })).toBeUndefined()
      expect(JSON.stringify(await ui.drawn())).not.toMatch(/Options|"position":"absolute"|menu\.tsx/)
      await ui.unmount()
    }
  })

  test('a pick sets the mode and the dropdown shows it; the mode in use again changes nothing', async ($, on) => {
    const { clock, toasts, opened } = engine(on)
    await open($, clock)
    const band = await $.ui.mount({ ...ABOVE, surface: 'desktop' })
    const pick = async (value: string) => {
      await band.select({ key: 'warm', value })
      await clock.settle()
      return { said: toasts[toasts.length - 1], shown: (await band.find({ key: 'warm' }))?.props.value }
    }
    expect(await pick('on')).toEqual({ said: 'Keep-warm is on for this chat, with a fresh budget.', shown: 'on' })
    expect(await pick('on')).toEqual({ said: 'Keep-warm is already on for this chat.', shown: 'on' })
    expect(await pick('off')).toEqual({ said: 'Keep-warm is off for this chat.', shown: 'off' })
    expect(await pick('auto')).toEqual({
      said: 'Keep-warm is auto for this chat (chats whose restart would cost $0.50 or more), with a fresh budget.',
      shown: 'auto',
    })
    expect(toasts.length).toBe(4)
    // Nothing opens a pane: the board is gone.
    expect(opened).toEqual([])
    await band.unmount()
  })

  test('a pick on a phone sets the mode the desktop then shows', async ($, on) => {
    const { clock, toasts } = engine(on, undefined, ['desktop', 'mobile'])
    await open($, clock)
    const phone = await $.ui.mount({ ...ABOVE, surface: 'mobile' })
    const desk = await $.ui.mount({ ...ABOVE, surface: 'desktop' })
    await phone.select({ key: 'warm', value: 'off' })
    await clock.settle()
    expect(toasts[toasts.length - 1]).toBe('Keep-warm is off for this chat.')
    expect((await desk.find({ key: 'warm' }))?.props.value).toBe('off')
    await phone.unmount()
    await desk.unmount()
  })

  test('a pick that is not one of the three modes runs nothing', async ($, on) => {
    const { clock, toasts } = engine(on)
    await open($, clock)
    const band = await $.ui.mount({ ...ABOVE, surface: 'desktop' })
    for (const value of ['rm -rf', 'On', 'handoff', '']) {
      // The engine may refuse a value the dropdown never listed; either way nothing of the mod's runs.
      await band.select({ key: 'warm', value }).catch(() => undefined)
    }
    await clock.settle()
    expect(toasts).toEqual([])
    expect((await band.find({ key: 'warm' }))?.props.value).toBe('auto')
    await band.unmount()
  })

  test('a chat that is off draws nothing above the prompt, and has no status line', async ($, on) => {
    const { clock, statuses } = engine(on, { [`on:${SESSION}`]: false })
    await open($, clock)
    await clock.advance(20_000)
    const ui = await $.ui.mount({ ...ABOVE, surface: 'desktop' })
    expect(JSON.stringify(await ui.drawn())).not.toMatch(/Status:|Cache status|Client|Keep warm|Select/)
    await ui.unmount()
    expect(statuses.filter(s => s !== undefined)).toEqual([])
  })
})
