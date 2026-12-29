import { requireInput } from './input-guard.js';
import WebSocket from 'ws';

/** 鼠标按键名到 VirtualDesktop.Server 协议 v2 按钮编号的映射表。 */
const MOUSE_BUTTON_CODES = new Map([
  ['left', 1],
  ['right', 2],
  ['middle', 3],
  ['x1', 4],
  ['x2', 5],
]);

/** 解析并校验鼠标按钮编号（支持名称或 1..5 整数）。 */
const resolveMouseButton = (button = 'left') => {
  if (Number.isInteger(button) && button >= 1 && button <= 5) return button;
  const code = MOUSE_BUTTON_CODES.get(String(button).trim().toLowerCase());
  if (!code) throw new Error(`remote-invalid-mouse-button:${button}`);
  return code;
};

/** 校验归一化坐标 [0, 1]。 */
const assertNormalizedAxis = (value, field) => {
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0 || num > 1) {
    throw new Error(`remote-invalid-normalized-${field}`);
  }
  return num;
};

/** 校验相对像素偏移或滚轮步进范围。 */
const assertRange = (value, min, max, field) => {
  const num = Number(value);
  if (!Number.isFinite(num) || num < min || num > max) {
    throw new Error(`remote-invalid-${field}`);
  }
  return num;
};

/**
 * VirtualDesktop.Server 协议 v2 远端桌面与键鼠客户端。
 * 支持单帧抓取、键盘按压/长按、鼠标绝对/相对移动、左/右/中键点击、滚轮及一键释放。
 */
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
    this.frameSequence = 0;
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
        this.snapshotFrame = {
          buffer: data.subarray(1),
          observedAt: Date.now(),
          frameSeq: ++this.frameSequence,
          source: 'remote-gamepad',
        };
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
    if (!['session.authenticate', 'desktop.snapshot'].includes(payload.type)) requireInput('remote-gamepad');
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

  async next(options = {}) {
    if (this.snapshotInFlight) throw new Error('remote-snapshot-already-in-flight');
    const capture = options.capture ?? 'gdi';
    const quality = Number.isInteger(options.quality) ? options.quality : 85;
    this.snapshotInFlight = true;
    this.snapshotFrame = undefined;
    try {
      const reply = await this.request({ type: 'desktop.snapshot', capture, quality }, 'desktop.ready');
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

  /** 将鼠标移动到当前显示器的归一化坐标 (x, y) ∈ [0, 1]。 */
  mouseMove(x, y) {
    return this.request({
      type: 'input.send',
      kind: 'MouseMove',
      x: assertNormalizedAxis(x, 'x'),
      y: assertNormalizedAxis(y, 'y'),
    }, 'input.accepted');
  }

  /** 发送相对鼠标位移（用于 3D 视角转向）。 */
  mouseRelative(dx, dy) {
    return this.request({
      type: 'input.send',
      kind: 'MouseRelative',
      x: assertRange(dx, -16384, 16384, 'dx'),
      y: assertRange(dy, -16384, 16384, 'dy'),
    }, 'input.accepted');
  }

  /** 按下鼠标键（默认左键）。 */
  mouseDown(button = 'left') {
    return this.request({
      type: 'input.send',
      kind: 'MouseDown',
      code: resolveMouseButton(button),
    }, 'input.accepted');
  }

  /** 抬起鼠标键（默认左键）。 */
  mouseUp(button = 'left') {
    return this.request({
      type: 'input.send',
      kind: 'MouseUp',
      code: resolveMouseButton(button),
    }, 'input.accepted');
  }

  /** 点击指定归一化坐标或原地点击鼠标键，保证异常时也会抬起按键。 */
  async click({ x, y, button = 'left', downTimeMs = 25 } = {}) {
    const code = resolveMouseButton(button);
    const holdMs = assertRange(downTimeMs, 1, 10000, 'downTimeMs');
    if (x !== undefined && y !== undefined) {
      await this.mouseMove(x, y);
    }
    let released = false;
    const release = () => {
      if (released) return Promise.resolve();
      released = true;
      return this.mouseUp(code);
    };
    try {
      await this.mouseDown(code);
      await new Promise((resolve) => setTimeout(resolve, holdMs));
      await release();
    } catch (error) {
      try { await release(); } catch { this.close(); }
      throw error;
    }
  }

  /** 原地或指定位置中键点击（用于 3D 锁敌/视角回正）。 */
  middleClick(options = {}) {
    return this.click({ ...options, button: 'middle' });
  }

  /** 原地或指定位置右键点击（用于闪避/取消/副技能）。 */
  rightClick(options = {}) {
    return this.click({ ...options, button: 'right' });
  }

  /** 发送鼠标滚轮事件，范围 [-120, 120]。 */
  scroll(dx = 0, dy = 0) {
    return this.request({
      type: 'input.send',
      kind: 'Scroll',
      x: assertRange(dx, -120, 120, 'scroll-x'),
      y: assertRange(dy, -120, 120, 'scroll-y'),
    }, 'input.accepted');
  }

  /** 发送文本输入（要求当前无按住的按键）。 */
  textInput(text) {
    if (typeof text !== 'string' || !text.length || text.length > 4096 || text.includes('\0')) {
      throw new Error('remote-invalid-text-input');
    }
    return this.request({ type: 'input.send', kind: 'TextInput', data: text }, 'input.accepted');
  }

  /** 强制释放本会话所有已按住的键盘、鼠标及虚拟手柄按键，防止卡键。 */
  releaseAll() {
    return this.request({ type: 'input.send', kind: 'ReleaseAll' }, 'input.accepted');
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
