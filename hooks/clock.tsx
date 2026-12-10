// The ticking part of the band above the prompt. It counts the seconds down on
// the drawing's own frame clock, between the mod's 15-second checks, and turns
// to the cold line the moment the window closes.
import type { ClientModule } from 'claude-code'

type Props = {
  /** The line while warm, `{clock}` where the time left goes. */
  warm: string
  /** The line once the window has closed. */
  cold: string
  /** When the window closes (ms); null: no clock. */
  until: number | null
  /** Warm when the mod drew it. */
  live: boolean
  /** The mod's clock when it drew (ms): the count starts there, and a later drawing that is ahead moves it on. */
  now: number
  /** Dim words. */
  dim: boolean
  /** The word of the warm line, and of the cold one, drawn bold and undimmed where the line holds it. */
  strongWarm?: string
  strongCold?: string
  /** That word's colour while warm, and once cold: a theme key (`success`, `error`) or a raw colour. */
  colorWarm?: string
  colorCold?: string
}

/** Ticks since the first drawing, and its time. */
type State = { n: number; t0: number }

function clock(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000))
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`
}

const Clock: ClientModule<Props, State> = (p, surface) => {
  const { Box, Text } = surface.elements
  let s = surface.state
  if (s === undefined) {
    // The first call: the timer starts once, with the state, so a redraw before the first tick starts no second one.
    s = { n: 0, t0: p.now }
    surface.setState(s)
    surface.every(1000, () => {
      const was = surface.state
      if (was === undefined) {
        return
      }
      surface.setState({ n: was.n + 1, t0: was.t0 })
    })
  }
  const now = Math.max(p.now, s.t0 + s.n * 1000)
  const isWarm = p.live && (p.until === null || now < p.until)
  const text = isWarm ? p.warm.replace('{clock}', clock(p.until === null ? 0 : p.until - now)) : p.cold
  const strong = (isWarm ? p.strongWarm : p.strongCold) ?? ''
  const color = isWarm ? p.colorWarm : p.colorCold
  const at = strong === '' ? -1 : text.indexOf(strong)
  if (at < 0) {
    return (
      <Box>
        <Text dimColor={p.dim} wrap="truncate-end">
          {text}
        </Text>
      </Box>
    )
  }
  return (
    <Box>
      <Text dimColor={p.dim} wrap="truncate-end">
        {text.slice(0, at)}
        <Text weight="bold" dimColor={false} color={color}>
          {strong}
        </Text>
        {text.slice(at + strong.length)}
      </Text>
    </Box>
  )
}

export default Clock
