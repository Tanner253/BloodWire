export type Status = 'offline' | 'connecting' | 'online' | 'reconnecting'
export type SnapshotHz = 10 | 12 | 15 | 20 | 30 | 60
export type Json = null | boolean | number | string | Json[] | { [key: string]: Json }

// Keep the server entry point usable in Node projects without the DOM lib.
type CompiledWasm = typeof globalThis extends {
  WebAssembly: { Module: { prototype: infer Module } }
} ? Module & object : never

export interface Input {
  readonly x: number
  readonly y: number
  readonly buttons: number
}

/** State is the object returned by the game’s spawn function. */
export type Player<State extends object = object> = State & {
  readonly id: string
  readonly name: string
  readonly connected: boolean
  readonly ack: number
}

export type Move<State extends object> = (player: Player<State>, input: Input, dt: number) => void

export interface Network {
  /** Round-trip time and jitter in milliseconds. Loss is a percentage. */
  latency: number
  jitter: number
  loss: number
}

export interface Frame<State extends object = object, World extends object = object> {
  type: 'frame'
  tick: number
  epoch: number
  players: Player<State>[]
  world: World
  owner: string | null
  network: Network
  sent: number
  dropped: number
}

export interface GameEvent {
  type: 'event'
  name: string
  tick: number
  data: Json
}

export interface SubmitReceipt {
  /** Per-seat action sequence, independent of movement acknowledgements. */
  readonly seq: number
  readonly tick: number
  /** Processed means the action hook ran. Check game state for the gameplay outcome. */
  readonly status: 'processed' | 'rejected'
}

export interface SubmitOptions {
  /** Total deadline including reconnection time. Defaults to 10000 ms. */
  timeoutMs?: number
}

/** BUSY means a submission is pending. UNAVAILABLE means no request was sent.
 * UNKNOWN means the server may have run the hook. Inspect game state before retrying. */
export type SubmitErrorCode = 'BUSY' | 'UNAVAILABLE' | 'UNKNOWN'

export interface ClientEvents<State extends object, World extends object> {
  status: Status
  frame: Frame<State, World>
  event: GameEvent
  error: string
}

export interface ConnectOptions<State extends object = object> {
  /** Defaults to /wire on the page’s current host. Required outside a browser. */
  url?: string
  room?: string
  name?: string
  auth?: Json
  autoReconnect?: boolean
  /** With autoReconnect, retry after this much inbound silence or time awaiting a resume welcome. Default 3000 ms. */
  reconnectTimeoutMs?: number
  /** Initial join deadline only. Default 8000 ms. */
  timeoutMs?: number
  wasm?: CompiledWasm | ArrayBuffer | ArrayBufferView
  /** Use the same synchronous movement function as the server for prediction. */
  move?: Move<State>
  predict?: boolean
  /** Mutate the first argument to interpolate a remote player. */
  interpolate?: false | null | ((player: Player<State>, a: Player<State>, b: Player<State>, t: number) => void)
}

export interface ClientStats {
  sent: number
  received: number
  jitter: number
  buffer: number
  pending: number
  snapshotHz: SnapshotHz
}

export interface GameClient<State extends object = object, World extends object = object> {
  /** Last joined seat. Compare across online events to detect a replacement after expiry. */
  readonly id: string
  readonly room: string
  /** True only while connected as room owner. */
  readonly owner: boolean
  readonly status: Status
  readonly ping: number
  readonly inviteURL: string
  readonly tools: boolean
  readonly stats: ClientStats
  /** Copy of the current connection's last snapshot. Null while disconnected or awaiting the first frame. */
  readonly latest: Frame<State, World> | null
  predict: boolean
  /** Subscribe and return an unsubscribe function. */
  on<K extends keyof ClientEvents<State, World>>(event: K, handler: (value: ClientEvents<State, World>[K]) => void): () => void
  /** Held until changed or disconnected. Calls while disconnected are ignored. */
  input(x: number, y: number, buttons?: number): void
  action(name: string, data?: Json): boolean
  /** Submit up to 2 KiB of JSON. Retries on the same seat until a receipt or deadline.
   * One submission at a time. Delivery errors have a code of type SubmitErrorCode. */
  submit(name: string, data?: Json, options?: SubmitOptions): Promise<SubmitReceipt>
  /** Development only. Disconnect before the next submission's receipt to exercise automatic recovery. */
  interruptReceipt(): boolean
  /** Test automatic reconnection in development. Only interrupts this client. */
  interrupt(): boolean
  simulate(network?: Partial<Network>): boolean
  /** Predicted and interpolated copy. Null until a frame arrives on the current connection. */
  sample(): Frame<State, World> | null
  /** Stop retries and clear live state. Repeated calls are safe. */
  close(): void
}

export function connectGame<State extends object = object, World extends object = object>(
  options?: ConnectOptions<State>
): Promise<GameClient<State, World>>
