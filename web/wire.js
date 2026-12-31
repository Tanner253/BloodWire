// JSON control messages, optional binary inputs over WebSocket. No rendering or game loop required.
export class Wire extends EventTarget {
  #socket = null;
  #auth;
  #session = null;
  #heartbeat;
  #watchdog;
  #reconnectTimeoutMs;
  #retry;
  #attempt = 0;

  constructor({ url, room = '', name = 'Pilot', autoReconnect = true, reconnectTimeoutMs = 3000, auth, core } = {}) {
    super();
    if (!url && !globalThis.location) throw new TypeError('Pass a WebSocket url outside a browser');
    this.#auth = auth;
    this.core = core;
    this.url = url || `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/wire`;
    const target = new URL(this.url);
    if (auth != null && target.protocol !== 'wss:' && !['127.0.0.1','localhost','[::1]'].includes(target.hostname))
      throw new TypeError('Private sessions require wss://');
    if (target.username || target.password || target.hash) throw new TypeError('Invalid WebSocket URL');
    this.room = room;
    this.name = name;
    this.autoReconnect = autoReconnect;
    if (!Number.isInteger(reconnectTimeoutMs) || reconnectTimeoutMs < 1 || reconnectTimeoutMs > 2147483647)
      throw new RangeError('reconnectTimeoutMs must be a positive timer interval');
    this.#reconnectTimeoutMs = reconnectTimeoutMs;
    this.status = 'offline';
    this.id = null;
    this.owner = false;
    this.seq = 0;
    this.ping = 0;
    this.sent = this.received = this.lastTick = 0;
  }

  on(type, handler) {
    this.addEventListener(type, event => handler(event.detail));
    return this;
  }

  connect() {
    if (this.status === 'offline') this.#open();
    return this;
  }

  input(x, y, buttons=0) {
    const axis = n => Number.isFinite(n) ? Math.max(-1, Math.min(1, n)) : 0;
    const seq = this.seq + 1;
    if (this.core && this.status === 'online' && this.#socket?.readyState === WebSocket.OPEN) {
      if(this.#socket.bufferedAmount>65536)return;
      const bytes = this.core.pack(seq,axis(x),axis(y),buttons & 65535);
      this.#socket.send(bytes);
      this.sent += bytes.byteLength;
      this.seq = seq;
      return seq;
    }
    if (this.command('input', { x: axis(x), y: axis(y), buttons: buttons & 65535, seq })) {
      this.seq = seq;
      return seq;
    }
  }

  // Publish a complete flat state object in a default shared-state room.
  sync(state) {
    if (!state || typeof state !== 'object' || Array.isArray(state) ||
        !Object.values(state).every(v => typeof v === 'boolean' || typeof v === 'string' || Number.isFinite(v)) ||
        JSON.stringify(state).length > 1024) throw new TypeError('Send a flat JSON object up to 1024 characters')
    const seq = (this.update || 0) + 1;
    if (this.command('sync', { seq, state })) {
      this.update = seq;
      return seq;
    }
  }

  command(type, fields = {}) {
    if (this.status !== 'online' || this.#socket?.readyState !== WebSocket.OPEN) return false;
    const text = JSON.stringify({ ...fields, type });
    this.#socket.send(text);
    this.sent += new TextEncoder().encode(text).length;
    return true;
  }

  interrupt() {
    if (this.status !== 'online' || !this.autoReconnect || !this.#socket) return false;
    this.#socket.close(4000, 'Development reconnect test');
    return true;
  }

  close() {
    clearTimeout(this.#retry);
    clearTimeout(this.#watchdog);
    clearInterval(this.#heartbeat);
    const socket = this.#socket;
    this.#socket = null;
    socket?.close();
    this.#attempt = 0;
    this.#setStatus('offline');
  }

  #emit(type, detail) {
    this.dispatchEvent(new CustomEvent(type, { detail }));
  }

  #setStatus(status) {
    if (this.status === status) return;
    // Keep the last room and ID for seat comparisons. Authority and latency
    // belong only to the live transport.
    if (status !== 'online') {
      this.owner = false;
      this.ping = 0;
    }
    this.status = status;
    this.#emit('status', status);
  }

  #open() {
    let socket;
    try {
      socket = new WebSocket(this.url);
    } catch (error) {
      this.close();
      this.#emit('error', { type: 'error', message: error.message });
      return;
    }
    this.#socket = socket;
    // A half-open connection may never emit close. After the first join,
    // bound both inbound silence and each attempt to receive a new welcome.
    // One timer per socket avoids allocating a timeout on every snapshot.
    let welcomed = false, lastActivity = performance.now();
    const check = () => {
      if (socket !== this.#socket) return;
      const left = this.#reconnectTimeoutMs - (performance.now() - lastActivity);
      if (left > 0) {
        this.#watchdog = setTimeout(check, left);
        return;
      }
      // Retire this socket before closing. A delayed close or buffered
      // welcome from the old transport must not affect the replacement.
      this.#lost(socket);
      socket.close();
    };
    if (this.autoReconnect && this.#session) this.#watchdog = setTimeout(check, this.#reconnectTimeoutMs);
    socket.onopen = () => {
      if (socket !== this.#socket) return;
      const join = { type: 'join', room: this.room, name: this.name, auth:this.#auth };
      if (this.#session?.room === this.room && this.#session?.url === this.url) {
        join.token = this.#session.token;
      }
      try {
        const data = JSON.stringify(join)
        if (new TextEncoder().encode(data).length > 4096) throw Error('Join payload exceeds 4 KiB')
        socket.send(data)
      } catch {
        this.close()
        this.#emit('error',{type:'error',message:'Could not encode join request within 4 KiB.'})
      }
    };
    socket.onmessage = event => {
      if (socket !== this.#socket) return;
      let message;
      try {
        this.received += new TextEncoder().encode(event.data).length;
        message = JSON.parse(event.data);
      } catch {
        message = { type: 'error', message: 'Expected a JSON message from the server' };
      }
      if (typeof message?.type !== 'string') return;
      if (message.type === 'welcome' && this.autoReconnect && !welcomed) {
        welcomed = true;
        clearTimeout(this.#watchdog);
        this.#watchdog = setTimeout(check, this.#reconnectTimeoutMs);
      }
      if (welcomed) lastActivity = performance.now();
      this.#receive(message);
    };
    // Some runtimes report a failed HTTP upgrade as error without close.
    // The socket identity check makes the usual error + close pair safe.
    socket.onerror = socket.onclose = () => this.#lost(socket);
    this.#setStatus(this.#attempt ? 'reconnecting' : 'connecting');
  }

  #lost(socket) {
    if (socket !== this.#socket) return;
    this.#socket = null;
    clearTimeout(this.#watchdog);
    clearInterval(this.#heartbeat);
    if (!this.autoReconnect) {
      const joining = this.status === 'connecting';
      this.close();
      if (joining) this.#emit('error', { type: 'error', message: 'Connection closed before joining the game.' });
      return;
    }
    const delay = Math.min(5000, 250 * 2 ** this.#attempt++);
    this.#retry = setTimeout(() => this.#open(), delay);
    this.#setStatus('reconnecting');
  }

  #receive(message) {
    // No state from this socket is usable until its own welcome arrives.
    if (this.status !== 'online' && message.type !== 'welcome' && message.type !== 'error') return;
    if (message.type === 'welcome') {
      if (this.status === 'online') return;
      this.lastTick = -1;
      if (this.#session?.token !== message.token) this.seq = this.update = 0;
      if (Number.isSafeInteger(message.seq)) this.seq = message.seq;
      if (Number.isSafeInteger(message.update)) this.update = message.update;
      this.id = message.id;
      this.owner = message.owner;
      this.room = message.room;
      this.#session = { url: this.url, room: this.room, token: message.token };
      this.#attempt = 0;
      clearInterval(this.#heartbeat);
      this.#heartbeat = setInterval(() => this.command('ping', { time: Date.now() }), 1000);
      this.#setStatus('online');
      if (this.status !== 'online') return;
    } else if (message.type === 'frame') {
      if (message.tick <= this.lastTick) return;
      this.lastTick = message.tick;
      if ('owner' in message) this.owner = message.owner === this.id;
    } else if (message.type === 'pong' && Number.isFinite(message.time)) {
      this.ping = Math.max(0, Date.now() - message.time);
      this.#emit('ping', this.ping);
    } else if (message.type === 'error') {
      this.close();
    }
    this.#emit(message.type, message);
  }
}
