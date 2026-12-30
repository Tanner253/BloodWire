// Local developer notes. Capture pixels and state together, before the next tick.
function picture(canvas, frame) {
  const shot = document.createElement('canvas')
  const scale = Math.min(1, 1600 / Math.max(canvas.width, canvas.height))
  shot.width = Math.round(canvas.width * scale)
  shot.height = Math.round(canvas.height * scale)
  const ctx = shot.getContext('2d')
  ctx.drawImage(canvas, 0, 0, shot.width, shot.height)
  const player = frame.players.find(p => p.id === frame.myId)
  const point = Number.isFinite(player?.x) && Number.isFinite(player?.y) ? '   x ' + Math.round(player.x) + '   y ' + Math.round(player.y) : ''
  const angle = Number.isFinite(player?.angle) ? '   ' + Math.round(player.angle * 180 / Math.PI) + '°' : ''
  const label = 'BloodWire   tick ' + frame.tick + point + angle
  ctx.font = '13px monospace'
  ctx.fillStyle = 'rgba(23,24,28,.9)'
  ctx.fillRect(0, 0, ctx.measureText(label).width + 22, 30)
  ctx.fillStyle = '#fff'
  ctx.fillText(label, 11, 20)
  return shot
}

export function installPins({ canvas, getFrame, restore, notify }) {
  if (!['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)) return
  const n = new URLSearchParams(location.search).get('pin')
  if (/^[1-9]\d{0,8}$/.test(n)) {
    fetch('/api/pins/' + n).then(async response => {
      if (!response.ok) throw new Error()
      const pin = await response.json()
      restore(pin.frame)
      notify('Pin #' + n + ' · ' + pin.note)
    }).catch(() => notify('Could not load pin #' + n))
  }

  let open = false
  window.addEventListener('keydown', event => {
    if (event.key !== 'F9' || event.repeat || open) return
    event.preventDefault()
    const frame = structuredClone(getFrame())
    if (!frame || !canvas.width || !canvas.height) return notify('Wait for a game frame')
    const shot = picture(canvas, frame)
    const dialog = document.createElement('dialog')
    dialog.setAttribute('aria-label', 'Pin a note')
    dialog.style.cssText = 'width:min(440px,90vw);box-sizing:border-box;padding:18px;margin:auto;background:#17181c;border:1px solid #45464c;border-radius:12px;color:white;font:inherit;box-shadow:0 14px 64px #0008'
    dialog.innerHTML = '<form style="display:grid;gap:12px">' +
      '<label for="pin-note" style="font-weight:600">Pin a note · Tick ' + Number(frame.tick) + '</label>' +
      '<input id="pin-note" maxlength="600" required autofocus autocomplete="off" placeholder="What is wrong here?" style="box-sizing:border-box;width:100%;background:#101115;color:white;border:1px solid #515257;border-radius:8px;padding:12px;font:inherit;outline-color:#ff5247">' +
      '<div style="display:flex;align-items:center;justify-content:space-between;gap:10px">' +
      '<small style="color:#bebfc5" role="status">Esc to cancel</small>' +
      '<button type="submit" style="border:0;border-radius:8px;background:#ff5247;color:#17181c;padding:10px 16px;font:inherit;font-weight:700;cursor:pointer">Save ↵</button></div></form>'
    shot.style.cssText = 'display:block;width:100%;max-height:36vh;object-fit:contain;border-radius:6px'
    dialog.querySelector('input').before(shot)
    const input = dialog.querySelector('input')
    const button = dialog.querySelector('button')
    dialog.onclose = () => {
      dialog.remove()
      open = false
    }
    dialog.onkeydown = e => e.stopPropagation()
    dialog.querySelector('form').onsubmit = async e => {
      e.preventDefault()
      const note = input.value.trim()
      if (button.disabled || !note) return
      button.disabled = true
      input.readOnly = true
      try {
        const res = await fetch('/api/pins', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ note, frame, image: shot.toDataURL('image/png') })
        })
        if (!res.ok) throw new Error()
        const result = await res.json()
        dialog.close()
        notify('Saved pin #' + result.n)
      } catch {
        dialog.querySelector('small').textContent = 'Could not save. Enter to retry.'
        button.disabled = false
        input.readOnly = false
        input.focus()
      }
    }
    document.body.append(dialog)
    open = true
    dialog.showModal()
  }, true)
}
