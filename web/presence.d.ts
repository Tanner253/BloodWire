export interface Pose { x: number; y: number; z: number; yaw: number }
export interface Peer {
  id: string
  name: string
  connected: true
  ack: number
  state: Pose
}
export interface Presence {
  readonly id: string
  readonly room: string
  readonly status: 'offline' | 'connecting' | 'online' | 'reconnecting'
  /** Returns false if offline or the last update was less than 1/30 second ago. */
  publish(pose: Omit<Pose, 'yaw'> & {yaw?: number}): boolean
  onPeers(handler: (peers: Peer[]) => void): () => void
  close(): void
}
export function connectPresence(options?: {
  url?: string
  name?: string
  room?: string
  auth?: string
}): Promise<Presence>
