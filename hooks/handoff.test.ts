// save_handoff, the tool the session-handoff skill calls: what it refuses, that
// it never writes over a handoff already there, and that it links the chain.
import { describe, expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

import { HANDOFF_HEADINGS } from './logic'

const NOW = 1_800_000_000_000
const SESSION = 'session-1'
const TOKENS = 300_000
const TRANSCRIPT = 'C:/Users/test/.claude/projects/p/session-1.jsonl'
const TOOL = 'mcp__cache-keeper__save_handoff'

type Body = Parameters<typeof test>[1]
type Engine = Parameters<Extract<Body, (...a: never[]) => unknown>>[0]

/** A brief with every heading, in order. */
const BRIEF = HANDOFF_HEADINGS.map(h => `## ${h}\n\nWhat this chat knows about ${h.toLowerCase()}.`).join('\n\n')

/** A warm Opus 5.5 chat; `failWrites`: the handoffs folder can't be written. */
function engine(on: On, failWrites = false) {
  const clock = mock.clock(on, { now: NOW })
  mock.store(on, { [`on:${SESSION}`]: true })
  mock.env(on, { USERPROFILE: 'C:\\Users\\test' })
  const files = new Set<string>()
  // The engine hands the writer the path in Windows' own form; kept here with forward slashes, as the mod spells it.
  const written: { path: string; text: string }[] = []
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.id', () => ({ value: SESSION }))
  on('session.info', () => ({ value: { transcriptPath: TRANSCRIPT, state: { status: 'idle' as const } } }))
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('tool.register', (_, e) => ({ value: { tool: e.name } }))
  on('session.usage', () => ({
    value: {
      startedAt: NOW - 3_600_000,
      context: { tokens: TOKENS, window: 1_000_000, percent: 30 },
      rateLimits: [],
      promptCache: { isWarm: true, expiresAt: NOW + 30 * 60_000, ttl: '1h' as const, recacheTokens: TOKENS },
    },
  }))
  on('session.model', () => ({ value: 'claude-opus-5-5' }))
  on('session.surfaces', () => ({ value: [] }))
  on('session.measure', (_, e) => ({ changed: e.changed }))
  on('session.messages', () => ({ value: [] }))
  on('ui.status', () => ({ value: undefined }))
  on('ui.toast', () => ({ value: undefined }))
  on('ui.log', () => ({ value: undefined }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  // As the engine does: a write with ifVersion 0 is refused while the file is there.
  on('fs.write', (_, e) => {
    if (failWrites) {
      throw new Error('Access is denied.')
    }
    if (e.ifVersion === 0 && files.has(e.path)) {
      return { value: { isSet: false, version: 1 } }
    }
    files.add(e.path)
    written.push({ path: e.path.replace(/\\/g, '/'), text: e.text })
    return { value: { isSet: true, version: 1 } }
  })
  return { clock, written }
}

async function open($: Engine, clock: { settle: () => Promise<void> }): Promise<void> {
  await $.session.start({ cwd: 'C:/work/project', surface: null, isInteractive: false })
  await clock.settle()
}

/** Claude calls the tool, as the skill tells it to: what the tool answered. */
async function save($: Engine, brief: string): Promise<string> {
  // The tool is the mod's own, so this build's types don't list it until the mod has loaded once.
  const call = $.tool.call as unknown as (input: Record<string, unknown>) => Promise<{ result?: unknown; text?: unknown }>
  const r = await call({ tool: TOOL, brief })
  return String(r.result ?? r.text ?? '')
}

describe('save_handoff', () => {
  test('a brief with every heading is saved, with the chat it came from and its transcript', async ($, on) => {
    const { clock, written } = engine(on)
    await open($, clock)
    const said = await save($, BRIEF)
    expect(said).toMatch(/^Saved to C:\/Users\/test\/\.claude\/cache-keeper\/handoffs\/[^/]+\.md\. Tell the person: in a new chat, say "Read /)
    expect(written.length).toBe(1)
    const doc = written[0]?.text ?? ''
    expect(said).toContain(written[0]?.path ?? '?')
    expect(doc).toContain('(written by Claude in the chat)')
    expect(doc).toContain(`The whole conversation is in \`${TRANSCRIPT}\``)
    expect(doc).toContain(BRIEF)
    expect(doc).not.toMatch(/before this one|taken out/)
  })

  test('it never writes over a handoff already there: the next takes the next free name and links the first', async ($, on) => {
    const { clock, written } = engine(on)
    await open($, clock)
    await save($, BRIEF)
    const said = await save($, BRIEF)
    const [a, b] = written
    expect(b?.path).toBe((a?.path ?? '').replace(/\.md$/, '-2.md'))
    expect(said).toContain(b?.path ?? '?')
    expect(b?.text).toContain(`The handoff before this one: \`${a?.path}\`.`)
  })

  test('a brief that leaves out a heading is refused, naming what to add; nothing is written', async ($, on) => {
    const { clock, written } = engine(on)
    await open($, clock)
    expect(await save($, BRIEF.replace('## Next steps', 'Next steps'))).toBe(
      'Not saved: the brief needs these headings, each on a line of its own as "## <heading>": Next steps. Add them and call save_handoff again.',
    )
    expect(written).toEqual([])
  })

  test('a brief holding a key is refused by its kind and line, without repeating it', async ($, on) => {
    const { clock, written } = engine(on)
    await open($, clock)
    // Put together as the test runs, so this file holds nothing a key scanner would flag.
    const secret = 'gh' + 'p_' + 'A1b2'.repeat(10)
    const lines = BRIEF.split('\n').length
    const said = await save($, `${BRIEF}\n\nThe token is ${secret}.`)
    expect(said).toBe(
      `Not saved: line ${lines + 2} looks like a GitHub token. Take it out (say where a secret is kept, never its value) and call save_handoff again.`,
    )
    expect(said).not.toContain(secret)
    expect(written).toEqual([])
  })

  test('an empty brief is refused', async ($, on) => {
    const { clock, written } = engine(on)
    await open($, clock)
    expect(await save($, '')).toBe('Not saved: give the brief as `brief`, in markdown.')
    expect(await save($, '  \n ')).toBe('Not saved: give the brief as `brief`, in markdown.')
    expect(written).toEqual([])
  })

  test('when the handoffs folder cannot be written, it says to give the brief in the reply', async ($, on) => {
    const { clock } = engine(on, true)
    await open($, clock)
    expect(await save($, BRIEF)).toBe(
      "Not saved: the handoffs folder couldn't be written. Give the person the brief in your reply instead, to paste into a new chat.",
    )
  })
})
