import WebSocket from 'ws';
import { setTimeout as sleep } from 'node:timers/promises';

export class RemoteGamepadClient {
  static async connect({ endpoint, token, timeoutMs = 4000 }) {
    const url = new URL(endpoint);
    if (!['ws:', 'wss:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
      throw new Error('RemoteGamepad 需要不含凭据的 WebSocket 地址');
    }
    if (url.pathname === '/') url.pathname = '/session';
    if (url.pathname !== '/session' || !token) throw new Error('需要 RemoteGamepad /session 地址和令牌');
    const client = new RemoteGamepadClient(url, timeoutMs);
    try {
      await client.request({ type: 'session.authenticate', protocol: 2, token }, 'session.ready');
      return client;
    } catch (error) {
      client.close();
      throw error;
    }
  }

  constructor(url, timeoutMs) {
    this.socket = new WebSocket(url, { handshakeTimeout: timeoutMs, maxPayload: 6 * 1024 * 1024 });
    this.timeoutMs = timeoutMs;
    this.pending = new Map();
    this.sequence = 0;
    this.socket.on('message', (data, binary) => this.onMessage(data, binary));
    this.socket.on('error', () => this.failPending('remote-connection-failed'));
    this.socket.on('close', () => this.failPending('remote-connection-closed'));
  }

  failPending(reason) {
    for (const pending of this.pending.values()) pending.reject(new Error(reason));
  }

  onMessage(data, binary) {
    if (binary) {
      // 协议 2 的图像二进制没有请求 ID，因此每个连接只允许一个在途截图。
      if (data[0] === 3 && this.snapshotInFlight) {
        this.snapshotFrame = { buffer: data.subarray(1), observedAt: Date.now(), source: 'remote-gamepad' };
      }
      return;
    }
    let message;
    try { message = JSON.parse(data.toString('utf8')); } catch { return; }
    const pending = this.pending.get(message.id)
      ?? ((message.type === 'session.ready' || message.type === 'session.error') ? this.pending.get('auth') : undefined);
    if (!pending) return;
    if (message.error || message.type === 'session.error' || message.type === 'operation.error') {
      pending.reject(new Error('remote-operation-rejected'));
    } else if (message.type === pending.responseType) {
      pending.resolve(message);
    }
  }

  request(payload, responseType) {
    const id = payload.type === 'session.authenticate' ? 'auth' : String(++this.sequence);
    return new Promise((resolve, reject) => {
      const finish = (fn, result) => {
        clearTimeout(timer);
        this.pending.delete(id);
        this.socket.off('open', send);
        fn(result);
      };
      const send = () => {
        this.socket.send(JSON.stringify({ ...payload, id }), (error) => {
          if (error) finish(reject, new Error('remote-send-failed'));
        });
      };
      const timer = setTimeout(() => {
        finish(reject, new Error(`remote-timeout:${responseType}`));
        // 超时后断开，避免旧二进制截图或迟到键盘动作进入下一步。
        this.close();
      }, this.timeoutMs);
      this.pending.set(id, { responseType, resolve: (message) => finish(resolve, message), reject: (error) => finish(reject, error) });
      if (this.socket.readyState === WebSocket.OPEN) send();
      else if (this.socket.readyState === WebSocket.CONNECTING) this.socket.once('open', send);
      else finish(reject, new Error('remote-connection-closed'));
    });
  }

  async next() {
    if (this.snapshotInFlight) throw new Error('remote-snapshot-already-in-flight');
    this.snapshotInFlight = true;
    this.snapshotFrame = undefined;
    try {
      const reply = await this.request({ type: 'desktop.snapshot', capture: 'gdi', quality: 85 }, 'desktop.ready');
      if (!this.snapshotFrame) throw new Error('remote-snapshot-frame-missing');
      const { width, height } = typeof reply.data === 'string' ? JSON.parse(reply.data) : reply.data;
      return { ...this.snapshotFrame, width, height };
    } finally {
      this.snapshotInFlight = false;
      this.snapshotFrame = undefined;
    }
  }

  key(kind, code) {
    return this.request({ type: 'input.send', kind, code }, 'input.accepted');
  }

  activate() {
    return this.request({ type: 'input.send', kind: 'MouseRelative', x: 0, y: 0 }, 'input.accepted');
  }

  async hold(keys, durationMs, observe) {
    if (!keys.length || !Number.isFinite(durationMs) || durationMs <= 0) throw new Error('remote-invalid-key-hold');
    let releaseOperation;
    const release = () => {
      releaseOperation ??= Promise.all(keys.map((code) => this.key('KeyUp', code)));
      return releaseOperation;
    };
    const startedAt = Date.now();
    let releaseTimer;
    const released = new Promise((resolve, reject) => {
      releaseTimer = setTimeout(() => {
        const releasedAt = Date.now();
        release().then(() => resolve(releasedAt), reject);
      }, durationMs);
    });
    try {
      const pressed = Promise.all(keys.map((code) => this.key('KeyDown', code)));
      const observed = pressed.then(() => observe?.({ startedAt, until: startedAt + durationMs }));
      // 计时从发送按下开始。键盘确认或截图延迟时仍按原预算发送松键。
      const [releasedAt] = await Promise.all([released, observed]);
      return { startedAt, releasedAt };
    } finally {
      clearTimeout(releaseTimer);
      try { await release(); } catch (error) {
        this.close();
        throw error;
      }
    }
  }

  async tap(code, durationMs = 100) {
    await this.hold([code], durationMs);
  }

  close() {
    this.socket.terminate();
  }
}
