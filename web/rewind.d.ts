type CompiledWasm = typeof globalThis extends {
  WebAssembly: { Module: { prototype: infer Module } }
} ? Module & object : never

export interface Point {
  x: number
  y: number
  z: number
}

export interface RewindBody {
  /** Stable server-assigned ID unique in this frame. */
  id: string
  x: number
  y: number
  z?: number
  radius: number
  /** A solid occluder. Cannot shoot or be scored as a hit. */
  blocker?: boolean
}

export interface RewindOptions {
  /** Inclusive history window in ticks, 0–24. Default 12. */
  maxRewindTicks?: number
  /** Maximum targets and blockers per tick, 1–256. Default 64. */
  maxBodies?: number
  /** Server-owned shot length, positive and at most 1e9. Default 1200. */
  maxDistance?: number
}

export interface Shot {
  /** Take this from the authenticated player on the server. */
  shooter: string
  /** Increasing uint32 shot ID, starting at 1 or higher. */
  seq: number
  /** Server simulation tick shown when the player fired. */
  tick: number
  dx: number
  dy: number
  dz?: number
  /** Optional server policy that may reduce the room's rewind window. */
  allowedAgeTicks?: number
}

export type ShotResult =
  | {ok:false; reason:'invalid' | 'future' | 'stale' | 'missing' | 'shooter' | 'replay'}
  | ({ok:true; tick:number; ageTicks:number; distance:number; origin:Point; point:Point} &
      ({kind:'hit' | 'blocked'; id:string} | {kind:'miss'; id:null}))

export interface Rewind {
  readonly latestTick: number | null
  record(tick: number, bodies: readonly RewindBody[]): void
  shoot(request: Shot): ShotResult
  clear(): void
}

export interface RaycastCore {
  castRay(origin: Point, direction: Point, maxDistance: number, bodies: readonly RewindBody[],
    skipIndex?: number): {index:number; distance:number} | null
}

/** Construct one history per room from a shared core, Wasm module or raw bytes. */
export function createRewind(
  source: RaycastCore | CompiledWasm | Uint8Array | ArrayBuffer,
  options?: RewindOptions,
): Rewind
