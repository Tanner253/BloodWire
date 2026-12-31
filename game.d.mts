import type { IncomingMessage, Server as HttpServer } from 'node:http'
import type { Server as HttpsServer } from 'node:https'
import type { Json, Move, Network, Player, SnapshotHz } from './web/client.js'

export type { Input, Json, Move, Network, Player, SnapshotHz } from './web/client.js'

export interface SpawnInfo {
  id: string
  name: string
  index: number
  bot: boolean
}

export interface GameContext<State extends object, World extends object> {
  world: World
  players: Player<State>[]
  tick: number
  dt: number
  room: string
  /** Omit playerId to broadcast to everyone in this room. */
  emit(name: string, data?: Json, playerId?: string): void
}

export interface GameDefinition<State extends object = object, World extends object = object> {
  capacity?: number
  world?(room: string): World
  spawn?(info: SpawnInfo): State
  move: Move<State>
  tick?(context: GameContext<State, World>): void
  /** Optional synchronous payload check. Only true forwards a message to action(). */
  validateAction?(name: string, data: unknown): boolean
  action?(context: GameContext<State, World> & { player: Player<State> }, name: string, data: unknown): void
  leave?(player: Player<State>, world: World): void
}

export interface JoinRequest {
  req: IncomingMessage
  room: string
  name: unknown
  auth: unknown
}

export interface GameOptions<State extends object = object, World extends object = object> {
  /** Opt-in single-writer recovery for JSON state on private, durable local storage. */
  recovery?: {
    directory: string
    key: string
    gameVersion: string
    /** Window for formerly connected players after boot. Defaults to 30000 ms. */
    rejoinMs?: number
    /** Reject active checkpoints older than this duration. Defaults to 120000 ms. */
    maxAgeMs?: number
  }
  path?: string
  capacity?: number
  snapshotHz?: SnapshotHz
  graceMs?: number
  /** Concurrent rooms. Defaults to 32. */
  maxRooms?: number
  /** Includes clients waiting to join. Defaults to 128. */
  maxClients?: number
  /** Application bytes pending per socket. Defaults to 262144. */
  maxBufferedBytes?: number
  /** Simulated deliveries pending per seat. Defaults to 128. */
  maxQueuedPerClient?: number
  /** Deadline from upgrade to successful join. Defaults to 6000 ms. */
  joinTimeoutMs?: number
  inputTimeoutTicks?: number
  allowTools?: boolean
  /** Test-only, supplies independent simulated transport noise per peer and channel. */
  transportRandom?(playerId: string, channel: 'input' | 'snapshot' | 'control'): number
  allowOrigin?(req: IncomingMessage): boolean
  /** Synchronous, checked for every join and resume. Only true permits entry. */
  authorize?(request: JoinRequest): boolean
  /** Wraps game hooks independently for each room. */
  record?(definition: GameDefinition<State, World>, room: string): GameDefinition<State, World>
  joinInfo?(req: IncomingMessage): Record<string, Json>
  onFault?(error: unknown, roomId: string | undefined): void
}

export interface RoomInfo {
  readonly id: string
  readonly tick: number
  readonly epoch: number
  readonly owner: string | null
  readonly network: Readonly<Network>
  readonly members: ReadonlyMap<string, { readonly id: string; readonly name: string; readonly index: number }>
}

export interface HubStats {
  rooms: number
  clients: number
  players: number
  bots: number
  reserved: number
  queued: number
  bufferedBytes: number
  /** Counts of confirmed actions and retries since this host started. */
  submitsProcessed: number
  submitsRejected: number
  receiptReplays: number
  submitConflicts: number
  connections: number
  rejected: number
  authDenied: number
  malformed: number
  rateLimited: number
  backpressureDrops: number
  staleDrops: number
  queueDrops: number
  frames: number
  bytesIn: number
  bytesOut: number
  faults: number
  maxRooms: number
  maxClients: number
  /** 1 once new seats are blocked by drain or close, otherwise 0. */
  draining: 0 | 1
  drainRemainingMs: number
  checkpoints?: number
  checkpointMaxMs?: number
  restoredRooms?: number
  restoredSeats?: number
  recoveryFailed?: 0 | 1
  uptimeMs: number
}

export interface GameHub {
  readonly rooms: ReadonlyMap<string, RoomInfo>
  /** Fresh aggregate gauges and lifetime counters. Contains no player data. */
  stats(): HubStats
  /** Allow only held-seat resumes until rooms empty or timeout (0–3600000 ms, default 30000). Leaves HTTP(S) open. */
  drain(ms?: number): Promise<void>
  /** Cut short any drain, stop upgrades and release rooms. Leaves HTTP(S) open. */
  close(): Promise<void>
}

/** Attach a BloodWire simulation to an existing HTTP(S) server. All game hooks are synchronous. */
export function attachGame<State extends object = object, World extends object = object>(
  server: HttpServer | HttpsServer,
  definition: GameDefinition<State, World>,
  options?: GameOptions<State, World>
): GameHub
