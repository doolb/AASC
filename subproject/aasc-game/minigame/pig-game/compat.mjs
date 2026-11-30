// 仅在打包模块作用域提供 Three.js 所需的有限宿主能力，不向微信全局伪造 DOM 界面。
const host = globalThis;
export const document = host.document || {
    createElement(name) {
        if (name === 'canvas') return host.wx.createCanvas();
        if (name === 'img') return host.wx.createImage();
        throw new Error('小游戏不支持此 DOM 元素：' + name);
    },
    createElementNS(_, name) { return this.createElement(name); }
};
export const window = host.window || { devicePixelRatio: 1 };
export const self = host.self || host;
export const performance = host.performance || { now: () => Date.now() };
// 一些手机JSCore没有浏览器取消原语；仅注入打包模块作用域，共享时间线不需要宿主DOM。
export const DOMException = host.DOMException || class extends Error {
    constructor(message, name = 'Error') { super(message); this.name = name; }
};
export const AbortController = host.AbortController || class {
    constructor() {
        const listeners = new Map();
        this.signal = { aborted: false,
            addEventListener(type, fn, options) { if (type === 'abort') listeners.set(fn, Boolean(options?.once)); },
            removeEventListener(type, fn) { if (type === 'abort') listeners.delete(fn); } };
        this.abort = () => {
            if (this.signal.aborted) return;
            this.signal.aborted = true;
            for (const [fn, once] of [...listeners]) { if (once) listeners.delete(fn); fn(); }
        };
    }
};
