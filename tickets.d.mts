export interface TicketRequest {
  /** Trusted backend account ID, never a player-selected display name. */
  userId: string
  /** Empty to create, otherwise one specific uppercase seven-character room code. */
  room: string
  /** Initial admission lifetime in seconds. 1–300, default 60. */
  ttlSeconds?: number
}

/** Server only. Authenticate the account and authorize the room before calling issue. */
export function createTicketIssuer(options: {secret: string}): (request: TicketRequest) => string
