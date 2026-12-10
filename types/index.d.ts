export type Ttl = '5m' | '1h'
export type Mode = 'auto' | 'on' | 'off'
export type Status = 'busy' | 'waiting' | 'idle'

/** This chat's cache as Cache-Keeper reads it, at one tick. */
export type Snap = {
  now: number
  model: string
  modelLabel: string
  /** A list price is known for the model. */
  priced: boolean
  /** The tokens a cold send would write to the cache again. */
  tokens: number
  /** The engine reports a prompt cache at all. */
  hasCache: boolean
  isWarm: boolean
  expiresAt?: number
  ttl: Ttl
  /** A cold restart: the whole prefix written to the cache again. */
  restartUsd: number
  /** The same prefix read from a warm cache. */
  warmUsd: number
  /** One keep-alive ping: measured once one has run, else estimated. */
  pingUsd: number
  /** Writing a handoff brief from the warm cache, estimated. */
  handoffUsd: number
  status: Status
  missCauses: string[]
  sessionUsd?: number
  /** What keep-warm is doing, in a few words. */
  note: string
}

/** Keep-warm's own state for this chat; it lives through a reload. */
export type Keeper = {
  mode: Mode
  /** Spent on pings and a handoff since the main thread last sent. */
  spentUsd: number
  pings: number
  /** Stopped keeping warm for this idle stretch. */
  letGo: boolean
  lastPingAt?: number
  /** The last ping that read the cache: the cache lives from it. */
  lastGoodPingAt?: number
  pingModel?: string
  lastPingUsd?: number
  lastPingNote?: string
  handoffPath?: string
  /** The model of the last request that wrote or read the cache: another model starts cold. */
  cacheModel?: string
  /** The cache expiry that request left: a new one means another request used the cache. */
  cacheAt?: number
}

declare module 'claude-code' {
  interface PluginState {
    'cache-keeper': {
      snap: Shaped<Snap | null>
      keeper: Shaped<Keeper>
      /** Turned on in this chat with /cache-keeper-on. */
      isOn: boolean
    }
  }
}
