(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.WebpVp8Webm = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const utf8 = text => new TextEncoder().encode(text);
  const id = hex => Uint8Array.from(hex.match(/../g), byte => parseInt(byte, 16));
  function vint(value) {
    if (!Number.isSafeInteger(value) || value < 0) throw new Error('无效 EBML 长度');
    for (let n = 1; n <= 7; n++) {
      if (value < 2 ** (7 * n) - 1) {
        const out = new Uint8Array(n); let remain = value;
        for (let i = n - 1; i >= 0; i--) { out[i] = remain % 256; remain = Math.floor(remain / 256); }
        out[0] |= 1 << (8 - n); return out;
      }
    }
    throw new Error('EBML 长度过大');
  }
  function u(value) {
    if (!Number.isSafeInteger(value) || value < 0) throw new Error('无效 EBML 整数');
    const bytes = []; do { bytes.unshift(value % 256); value = Math.floor(value / 256); } while (value);
    return Uint8Array.from(bytes);
  }
  function node(hex, parts) {
    const length = parts.reduce((total, part) => total + part.byteLength, 0);
    return [id(hex), vint(length), ...parts];
  }
  const element = (hex, ...parts) => node(hex, parts.flat());
  function remux(buffer) {
    const bytes = new Uint8Array(buffer), view = new DataView(buffer);
    const tag = (p, t) => p >= 0 && p + 4 <= bytes.length && [...t].every((c, i) => bytes[p + i] === c.charCodeAt(0));
    const read24 = p => bytes[p] + bytes[p + 1] * 256 + bytes[p + 2] * 65536;
    if (bytes.length < 12 || bytes.length > 128 * 1024 * 1024 || !tag(0, 'RIFF') || !tag(8, 'WEBP') || view.getUint32(4, true) + 8 !== bytes.length) return null;
    let width = 0, height = 0, duration = 0, animation = false; const frames = [];
    for (let pos = 12; pos + 8 <= bytes.length;) {
      const size = view.getUint32(pos + 4, true), start = pos + 8, end = start + size;
      if (end > bytes.length) return null;
      if (tag(pos, 'VP8X')) {
        if (size < 10) return null;
        width = read24(start + 4) + 1; height = read24(start + 7) + 1;
        if (width > 4096 || height > 4096) return null;
      }
      if (tag(pos, 'ANIM')) animation = true;
      if (tag(pos, 'ANMF')) {
        if (size < 26 || !width || !height || read24(start) || read24(start + 3) || read24(start + 6) + 1 !== width || read24(start + 9) + 1 !== height) return null;
        let ms = read24(start + 12); if (ms <= 10) ms = 100;
        const chunk = start + 16;
        if (!tag(chunk, 'VP8 ')) return null;
        const length = view.getUint32(chunk + 4, true), data = chunk + 8;
        if (length < 10 || data + length + (length & 1) !== end || (bytes[data] & 1) || bytes[data + 3] !== 0x9d || bytes[data + 4] !== 0x01 || bytes[data + 5] !== 0x2a || (view.getUint16(data + 6, true) & 0x3fff) !== width || (view.getUint16(data + 8, true) & 0x3fff) !== height) return null;
        frames.push({ data: bytes.subarray(data, data + length), timestamp: duration }); duration += ms;
        if (frames.length > 20000 || duration > 86400000) return null;
      }
      pos = end + (size & 1);
      if (pos > bytes.length) return null;
    }
    if (!animation || !frames.length) return null;
    const f64 = new Uint8Array(8); new DataView(f64.buffer).setFloat64(0, duration, false);
    const header = element('1a45dfa3', element('4286', u(1)), element('42f7', u(1)), element('42f2', u(4)), element('42f3', u(8)), element('4282', utf8('webm')), element('4287', u(4)), element('4285', u(2)));
    const info = element('1549a966', element('2ad7b1', u(1000000)), element('4d80', utf8('AASC')), element('5741', utf8('AASC')), element('4489', f64));
    const track = element('1654ae6b', element('ae', element('d7', u(1)), element('73c5', u(1)), element('83', u(1)), element('86', utf8('V_VP8')), element('e0', element('b0', u(width)), element('ba', u(height)))));
    const clusters = []; let start = -1, blocks = [];
    const flush = () => { if (start >= 0) clusters.push(...element('1f43b675', element('e7', u(start)), blocks)); };
    for (const frame of frames) {
      if (start < 0 || frame.timestamp - start > 30000) { flush(); start = frame.timestamp; blocks = []; }
      const time = frame.timestamp - start;
      blocks.push(...element('a3', Uint8Array.of(0x81, time >> 8, time & 255, 0x80), frame.data));
    }
    flush();
    const blob = new Blob([...header, ...element('18538067', info, track, clusters)], { type: 'video/webm' });
    return { blob, width, height, duration, frameCount: frames.length };
  }
  return { remux };
});
