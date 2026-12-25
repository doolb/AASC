'use strict';

// 零外部依赖标准 ISO/IEC 18004 QR Code 编码器（Byte 模式，ECC-L，支持版本 1–10，最多 271 字节）及 SSH 终端渲染。

// GF(256)（原多项式 x^8 + x^4 + x^3 + x^2 + 1 = 0x11d）
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
})();

function gfMul(a, b) {
  return a === 0 || b === 0 ? 0 : GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGenerator(degree) {
  let poly = [1];
  for (let i = 0; i < degree; i++) {
    const next = new Array(poly.length + 1).fill(0);
    const factor = GF_EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function rsCompute(data, ecCount) {
  const gen = rsGenerator(ecCount);
  const rem = new Uint8Array(ecCount);
  for (const byte of data) {
    const factor = byte ^ rem[0];
    for (let i = 0; i < ecCount - 1; i++) rem[i] = rem[i + 1];
    rem[ecCount - 1] = 0;
    if (factor !== 0) {
      for (let i = 0; i < ecCount; i++) rem[i] ^= gfMul(gen[i + 1], factor);
    }
  }
  return rem;
}

// 版本 1–10（ECC-L）：[totalCodewords, ecPerBlock, [[blockCount, dataCodewordsPerBlock], ...], alignmentPositions]
const VERSION_SPEC = {
  1:  [26,  7,  [[1, 19]], []],
  2:  [44,  10, [[1, 34]], [6, 18]],
  3:  [70,  15, [[1, 55]], [6, 22]],
  4:  [100, 20, [[1, 80]], [6, 26]],
  5:  [134, 26, [[1, 108]], [6, 30]],
  6:  [172, 18, [[2, 68]], [6, 34]],
  7:  [196, 20, [[2, 78]], [6, 22, 38]],
  8:  [242, 24, [[2, 97]], [6, 24, 42]],
  9:  [292, 30, [[2, 116]], [6, 26, 46]],
  10: [346, 18, [[2, 68], [2, 69]], [6, 28, 50]]
};

function selectVersion(byteLength) {
  for (let v = 1; v <= 10; v++) {
    const [, , groups] = VERSION_SPEC[v];
    const dataCapacity = groups.reduce((sum, [count, size]) => sum + count * size, 0);
    const countBits = v <= 9 ? 8 : 16;
    const totalBits = 4 + countBits + byteLength * 8;
    if (Math.ceil(totalBits / 8) <= dataCapacity) return v;
  }
  throw new Error('qr_payload_too_large');
}

function buildCodewords(bytes, version) {
  const [, ecPerBlock, groups] = VERSION_SPEC[version];
  const dataCapacity = groups.reduce((sum, [count, size]) => sum + count * size, 0);
  const bits = [];
  const pushBits = (val, len) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
  };
  // Byte 模式指示符 0100
  pushBits(0b0100, 4);
  pushBits(bytes.length, version <= 9 ? 8 : 16);
  for (const b of bytes) pushBits(b, 8);
  const maxBits = dataCapacity * 8;
  const term = Math.min(4, maxBits - bits.length);
  pushBits(0, term);
  while (bits.length % 8 !== 0) bits.push(0);
  const dataBytes = [];
  for (let i = 0; i < bits.length; i += 8) {
    let val = 0;
    for (let j = 0; j < 8; j++) val = (val << 1) | bits[i + j];
    dataBytes.push(val);
  }
  const pads = [0xec, 0x11];
  for (let p = 0; dataBytes.length < dataCapacity; p ^= 1) dataBytes.push(pads[p]);

  // 分块计算 Reed-Solomon 纠错码并交织输出
  const dataBlocks = [];
  const ecBlocks = [];
  let offset = 0;
  for (const [count, size] of groups) {
    for (let i = 0; i < count; i++) {
      const slice = Uint8Array.from(dataBytes.slice(offset, offset + size));
      offset += size;
      dataBlocks.push(slice);
      ecBlocks.push(rsCompute(slice, ecPerBlock));
    }
  }
  const result = [];
  const maxDataLen = Math.max(...dataBlocks.map(b => b.length));
  for (let i = 0; i < maxDataLen; i++) {
    for (const block of dataBlocks) if (i < block.length) result.push(block[i]);
  }
  for (let i = 0; i < ecPerBlock; i++) {
    for (const block of ecBlocks) result.push(block[i]);
  }
  return Uint8Array.from(result);
}

function formatBits(mask) {
  // ECC-L 指示位 = 01（2 bit） + mask（3 bit）
  const data = (0b01 << 3) | mask;
  let rem = data << 10;
  const poly = 0b10100110111;
  for (let i = 14; i >= 10; i--) {
    if ((rem >>> i) & 1) rem ^= poly << (i - 10);
  }
  return ((data << 10) | rem) ^ 0b101010000010010;
}

function versionBits(version) {
  let rem = version << 12;
  const poly = 0b1111100100101;
  for (let i = 17; i >= 12; i--) {
    if ((rem >>> i) & 1) rem ^= poly << (i - 12);
  }
  return (version << 12) | rem;
}

function createMatrix(version) {
  const size = version * 4 + 17;
  const modules = Array.from({ length: size }, () => new Uint8Array(size));
  const reserved = Array.from({ length: size }, () => new Uint8Array(size));

  const setFunc = (r, c, dark) => {
    if (r < 0 || r >= size || c < 0 || c >= size) return;
    modules[r][c] = dark ? 1 : 0;
    reserved[r][c] = 1;
  };

  // 三个定位符及分隔白边
  const drawFinder = (row, col) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const dark = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6 && (
          dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4)
        );
        setFunc(row + dr, col + dc, dark);
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  // 对齐图形（version >= 2）
  const align = VERSION_SPEC[version][3];
  for (let i = 0; i < align.length; i++) {
    for (let j = 0; j < align.length; j++) {
      if ((i === 0 && j === 0) || (i === 0 && j === align.length - 1) || (i === align.length - 1 && j === 0)) continue;
      const cr = align[i], cc = align[j];
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
          setFunc(cr + dr, cc + dc, dark);
        }
      }
    }
  }

  // 时序图形
  for (let i = 8; i < size - 8; i++) {
    if (!reserved[6][i]) setFunc(6, i, i % 2 === 0);
    if (!reserved[i][6]) setFunc(i, 6, i % 2 === 0);
  }

  // 格式信息预留区 + 暗模块
  for (let i = 0; i <= 8; i++) {
    if (i !== 6) {
      if (!reserved[8][i]) setFunc(8, i, false);
      if (!reserved[i][8]) setFunc(i, 8, false);
    }
  }
  for (let i = size - 8; i < size; i++) {
    if (!reserved[8][i]) setFunc(8, i, false);
    if (!reserved[i][8]) setFunc(i, 8, false);
  }
  setFunc(size - 8, 8, true);

  // 版本信息（version >= 7）
  if (version >= 7) {
    const bits = versionBits(version);
    for (let i = 0; i < 18; i++) {
      const dark = Boolean((bits >>> i) & 1);
      const a = Math.floor(i / 3), b = (i % 3) + size - 11;
      setFunc(a, b, dark);
      setFunc(b, a, dark);
    }
  }
  return { size, modules, reserved };
}

function maskCondition(mask, r, c) {
  switch (mask) {
    case 0: return (r + c) % 2 === 0;
    case 1: return r % 2 === 0;
    case 2: return c % 3 === 0;
    case 3: return (r + c) % 3 === 0;
    case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5: return ((r * c) % 2 + (r * c) % 3) === 0;
    case 6: return (((r * c) % 2 + (r * c) % 3) % 2) === 0;
    case 7: return (((r + c) % 2 + (r * c) % 3) % 2) === 0;
    default: return false;
  }
}

function writeFormatInfo(modules, size, mask) {
  const bits = formatBits(mask);
  const bit = i => (bits >>> i) & 1;
  // 左上格式区
  const coordsA = [
    [8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8],
    [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8]
  ];
  for (let i = 0; i < 15; i++) {
    const [r, c] = coordsA[i];
    modules[r][c] = bit(14 - i);
  }
  // 左下与右上格式区
  for (let i = 0; i < 7; i++) modules[size - 1 - i][8] = bit(14 - i);
  for (let i = 7; i < 15; i++) modules[8][size - 15 + i] = bit(14 - i);
}

function penaltyScore(modules, size) {
  let score = 0;
  for (let r = 0; r < size; r++) {
    let run = 1;
    for (let c = 1; c < size; c++) {
      if (modules[r][c] === modules[r][c - 1]) {
        run++;
        if (run === 5) score += 3;
        else if (run > 5) score += 1;
      } else run = 1;
    }
  }
  for (let c = 0; c < size; c++) {
    let run = 1;
    for (let r = 1; r < size; r++) {
      if (modules[r][c] === modules[r - 1][c]) {
        run++;
        if (run === 5) score += 3;
        else if (run > 5) score += 1;
      } else run = 1;
    }
  }
  let dark = 0;
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (modules[r][c]) dark++;
      if (r + 1 < size && c + 1 < size) {
        const v = modules[r][c];
        if (v === modules[r][c + 1] && v === modules[r + 1][c] && v === modules[r + 1][c + 1]) score += 3;
      }
    }
  }
  const ratio = Math.abs(Math.floor((dark * 100) / (size * size)) - 50);
  score += Math.floor(ratio / 5) * 10;
  return score;
}

function encodeQr(text) {
  const bytes = Buffer.from(String(text), 'utf8');
  const version = selectVersion(bytes.length);
  const codewords = buildCodewords(bytes, version);
  const { size, modules, reserved } = createMatrix(version);

  // 按标准 Z 字形双列从右下角向上/向下填充数据位
  let bitIndex = 0;
  const totalBits = codewords.length * 8;
  let upward = true;
  for (let col = size - 1; col >= 1; col -= 2) {
    if (col === 6) col--;
    for (let step = 0; step < size; step++) {
      const row = upward ? size - 1 - step : step;
      for (const c of [col, col - 1]) {
        if (reserved[row][c]) continue;
        let bit = 0;
        if (bitIndex < totalBits) {
          bit = (codewords[bitIndex >>> 3] >>> (7 - (bitIndex & 7))) & 1;
          bitIndex++;
        }
        modules[row][c] = bit;
      }
    }
    upward = !upward;
  }

  // 在 8 种掩码中选择罚分最低者
  let bestMask = 0;
  let bestScore = Infinity;
  let bestModules = null;
  for (let mask = 0; mask < 8; mask++) {
    const candidate = modules.map((row, r) => {
      const next = Uint8Array.from(row);
      for (let c = 0; c < size; c++) {
        if (!reserved[r][c] && maskCondition(mask, r, c)) next[c] ^= 1;
      }
      return next;
    });
    writeFormatInfo(candidate, size, mask);
    const score = penaltyScore(candidate, size);
    if (score < bestScore) {
      bestScore = score;
      bestMask = mask;
      bestModules = candidate;
    }
  }
  return { version, size, mask: bestMask, modules: bestModules };
}

// 终端紧凑渲染：每行输出两排模块（反色白底黑码，适合黑底 SSH 终端手机扫码）。
function renderQrTerminal(text, quietZone = 2) {
  const { size, modules } = encodeQr(text);
  const total = size + quietZone * 2;
  const isLight = (r, c) => {
    const mr = r - quietZone;
    const mc = c - quietZone;
    if (mr < 0 || mr >= size || mc < 0 || mc >= size) return true;
    return modules[mr][mc] === 0;
  };
  const lines = [];
  for (let r = 0; r < total; r += 2) {
    let line = '';
    for (let c = 0; c < total; c++) {
      const topLight = isLight(r, c);
      const bottomLight = r + 1 < total ? isLight(r + 1, c) : true;
      if (topLight && bottomLight) line += '█';
      else if (topLight && !bottomLight) line += '▀';
      else if (!topLight && bottomLight) line += '▄';
      else line += ' ';
    }
    lines.push(line);
  }
  return lines.join('\n');
}

// 零依赖 SVG 矢量二维码渲染，供浏览器申请页内联展示（无外部依赖）。
function renderQrSvg(text, quietZone = 4) {
  const { size, modules } = encodeQr(text);
  const total = size + quietZone * 2;
  const parts = [];
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (modules[r][c]) parts.push(`M${c + quietZone},${r + quietZone}h1v1h-1z`);
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="#ffffff"/><path fill="#111827" d="${parts.join('')}"/></svg>`;
}

// 紧凑二维码布尔矩阵，供原生桌面客户端直接绘制位图而无需引入额外编码库。
function renderQrGrid(text) {
  const { size, modules } = encodeQr(text);
  const rows = [];
  for (let r = 0; r < size; r++) {
    let row = '';
    for (let c = 0; c < size; c++) row += modules[r][c] ? '1' : '0';
    rows.push(row);
  }
  return { size, rows };
}

module.exports = { encodeQr, renderQrTerminal, renderQrSvg, renderQrGrid, rsCompute };
