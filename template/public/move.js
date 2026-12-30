// Shared rules. The server and the predicting client run this exact function.
export const width = 960, height = 480
export const cooldown = 1.25

export function move(p, input, dt) {
  if (p.frozen) return
  const length = Math.hypot(input.x, input.y)
  if (length && p.boost <= 0) {
    p.dx = input.x / length
    p.dy = input.y / length
  }

  const speed = p.boost > 0 ? 790 : 238 * Math.min(1, length)
  p.x = Math.max(32, Math.min(width - 32, p.x + p.dx * speed * dt))
  p.y = Math.max(39, Math.min(height - 32, p.y + p.dy * speed * dt))
  p.boost = Math.max(0, p.boost - dt)
  p.cooldown = Math.max(0, p.cooldown - dt)
}
