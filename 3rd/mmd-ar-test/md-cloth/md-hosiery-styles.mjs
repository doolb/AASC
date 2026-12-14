// MMD-AR 丝袜款式与程序化花纹贴图模块（纯 ESM，融合原 siwa textiles.js 16 款丝袜精华）
// 职责：提供 10 款经典纯色/油亮丝袜与 6 款镂空/花纹丝袜（细渔网、大渔网、植绒波点、竖条纹、蕾丝），
// 全部使用无外部依赖的 Canvas 2D 程序化无接缝平铺纹理，按需懒加载缓存。

export const SIWA_HOSIERY_STYLES = Object.freeze([
  Object.freeze({ key: 'classic-black', name: '经典透肉黑丝', dye: [0.092, 0.091, 0.098], gloss: 1.0, denier: 20, matte: 0.08, pattern: null, repeat: [1, 1], cutout: false }),
  Object.freeze({ key: 'milk-white', name: '纯欲奶白丝', dye: [0.94, 0.925, 0.891], gloss: 0.48, denier: 48, matte: 0.55, pattern: null, repeat: [1, 1], cutout: false }),
  Object.freeze({ key: 'natural-nude', name: '自然光腿肉丝', dye: [0.78, 0.63, 0.55], gloss: 0.60, denier: 18, matte: 0.42, pattern: null, repeat: [1, 1], cutout: false }),
  Object.freeze({ key: 'gloss-black', name: '日系油亮黑丝', dye: [0.075, 0.076, 0.088], gloss: 2.05, denier: 22, matte: 0.0, pattern: null, repeat: [1, 1], cutout: false }),
  Object.freeze({ key: 'gloss-caramel', name: '蜜桃油亮焦糖', dye: [0.44, 0.25, 0.17], gloss: 1.95, denier: 24, matte: 0.0, pattern: null, repeat: [1, 1], cutout: false }),
  Object.freeze({ key: 'mist-gray', name: '深灰冷雾丝袜', dye: [0.27, 0.29, 0.33], gloss: 0.65, denier: 32, matte: 0.32, pattern: null, repeat: [1, 1], cutout: false }),
  Object.freeze({ key: 'burgundy', name: '勃艮第酒红丝', dye: [0.34, 0.062, 0.105], gloss: 0.95, denier: 28, matte: 0.15, pattern: null, repeat: [1, 1], cutout: false }),
  Object.freeze({ key: 'midnight-blue', name: '暗夜宝蓝丝袜', dye: [0.085, 0.13, 0.29], gloss: 1.05, denier: 28, matte: 0.12, pattern: null, repeat: [1, 1], cutout: false }),
  Object.freeze({ key: 'smoky-violet', name: '落日烟熏紫丝', dye: [0.31, 0.21, 0.35], gloss: 0.82, denier: 26, matte: 0.20, pattern: null, repeat: [1, 1], cutout: false }),
  Object.freeze({ key: 'cocoa-brown', name: '美拉德可可棕', dye: [0.24, 0.15, 0.11], gloss: 0.88, denier: 30, matte: 0.18, pattern: null, repeat: [1, 1], cutout: false }),
  Object.freeze({ key: 'fine-fishnet', name: '纯黑细网渔网', dye: [0.080, 0.076, 0.085], gloss: 0.74, denier: 68, matte: 0.22, pattern: 'fineNet', repeat: [32, 46], cutout: true }),
  Object.freeze({ key: 'wide-fishnet', name: '朋克大网渔网', dye: [0.075, 0.072, 0.082], gloss: 0.82, denier: 78, matte: 0.20, pattern: 'wideNet', repeat: [14, 20], cutout: true }),
  Object.freeze({ key: 'polka-dot', name: '法式植绒波点', dye: [0.082, 0.079, 0.089], gloss: 0.85, denier: 24, matte: 0.18, pattern: 'polkaDot', repeat: [16, 26], cutout: false }),
  Object.freeze({ key: 'vertical-stripe', name: '显瘦竖条纹黑', dye: [0.085, 0.084, 0.095], gloss: 0.92, denier: 28, matte: 0.14, pattern: 'verticalStripe', repeat: [20, 10], cutout: false }),
  Object.freeze({ key: 'gothic-lace', name: '暗黑哥特蕾丝', dye: [0.085, 0.082, 0.092], gloss: 0.76, denier: 56, matte: 0.24, pattern: 'lace', repeat: [5, 10], cutout: true }),
  Object.freeze({ key: 'lolita-lace', name: '纯白洛丽塔蕾丝', dye: [0.942, 0.925, 0.902], gloss: 0.38, denier: 60, matte: 0.48, pattern: 'lace', repeat: [5, 10], cutout: true }),
]);

/**
 * 按 key 查找丝袜款式配置
 * @param {string} key
 */
export function getSiwaHosieryStyle(key) {
  return SIWA_HOSIERY_STYLES.find((s) => s.key === key) || SIWA_HOSIERY_STYLES[0];
}

function createCanvasCtx(size) {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  return canvas.getContext('2d');
}

function drawDiagonalNet(ctx, size, step, width, coarse) {
  for (const slope of [-1, 1]) {
    ctx.beginPath();
    for (let k = -size * 2; k <= size * 2; k += step) {
      ctx.moveTo(k, 0);
      ctx.lineTo(k + slope * size, size);
    }
    ctx.strokeStyle = coarse ? '#b8b8b8' : '#707070';
    ctx.lineWidth = width;
    ctx.stroke();
    ctx.strokeStyle = coarse ? '#ffffff' : '#a8a8a8';
    ctx.lineWidth = width * 0.45;
    ctx.stroke();
  }
}

function drawFineNet(ctx) {
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, 256, 256);
  drawDiagonalNet(ctx, 256, 256, 18, true);
  // 交叉结节增强放大后的编织真实感
  for (const [x, y] of [[0, 0], [256, 0], [128, 128], [0, 256], [256, 256]]) {
    ctx.fillStyle = '#ebebeb';
    ctx.beginPath();
    ctx.ellipse(x, y, 10, 16, -0.26, 0, Math.PI * 2);
    ctx.fill();
  }
}

function drawWideNet(ctx) {
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, 256, 256);
  drawDiagonalNet(ctx, 256, 256, 24, true);
  for (const [x, y] of [[0, 0], [256, 0], [128, 128], [0, 256], [256, 256]]) {
    ctx.fillStyle = '#f2f2f2';
    ctx.beginPath();
    ctx.ellipse(x, y, 13, 20, -0.24, 0, Math.PI * 2);
    ctx.fill();
  }
}

function drawPolkaDot(ctx) {
  ctx.fillStyle = '#4c4c4c';
  ctx.fillRect(0, 0, 256, 256);
  for (const [x, y] of [[64, 64], [192, 192]]) {
    const g = ctx.createRadialGradient(x, y, 4, x, y, 28);
    g.addColorStop(0, '#ffffff');
    g.addColorStop(0.72, '#e2e2e2');
    g.addColorStop(1, '#4c4c4c');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, 28, 0, Math.PI * 2);
    ctx.fill();
  }
}

function drawVerticalStripe(ctx) {
  ctx.fillStyle = '#383838';
  ctx.fillRect(0, 0, 256, 256);
  for (let x = 0; x < 256; x += 32) {
    const g = ctx.createLinearGradient(x, 0, x + 16, 0);
    g.addColorStop(0, '#3a3a3a');
    g.addColorStop(0.3, '#dcdcdc');
    g.addColorStop(0.5, '#ffffff');
    g.addColorStop(0.7, '#dcdcdc');
    g.addColorStop(1, '#3a3a3a');
    ctx.fillStyle = g;
    ctx.fillRect(x, 0, 16, 256);
  }
}

function drawLace(ctx) {
  ctx.fillStyle = '#050505';
  ctx.fillRect(0, 0, 512, 512);
  drawDiagonalNet(ctx, 512, 32, 1.8, false);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  const drawLeaf = (x, y, rot, sc) => {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(rot);
    ctx.scale(sc, sc);
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.bezierCurveTo(-21, -9, -23, -34, -8, -69);
    ctx.bezierCurveTo(12, -48, 19, -19, 0, 0);
    ctx.closePath();
    ctx.fillStyle = '#a4a4a4';
    ctx.fill();
    ctx.strokeStyle = '#ececec';
    ctx.lineWidth = 3.2;
    ctx.stroke();
    ctx.restore();
  };

  const drawBlossom = (x, y, sc, turn) => {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(turn);
    ctx.scale(sc, sc);
    for (let i = 0; i < 5; i++) {
      ctx.rotate((Math.PI * 2) / 5);
      ctx.beginPath();
      ctx.moveTo(-4, -6);
      ctx.bezierCurveTo(-19, -13, -26, -28, -16, -39);
      ctx.bezierCurveTo(-10, -45, 0, -42, 0, -40);
      ctx.bezierCurveTo(12, -45, 22, -33, 4, -6);
      ctx.closePath();
      ctx.fillStyle = '#9e9e9e';
      ctx.fill();
      ctx.strokeStyle = '#f4f4f4';
      ctx.lineWidth = 3.8;
      ctx.stroke();
    }
    ctx.fillStyle = '#f5f5f5';
    ctx.beginPath();
    ctx.arc(0, 0, 7, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  };

  for (let row = -1; row <= 1; row++) {
    for (let col = -1; col <= 1; col++) {
      ctx.save();
      ctx.translate(col * 512, row * 512);
      for (let strand = 0; strand < 2; strand++) {
        ctx.save();
        ctx.translate(strand * 256, strand * 256);
        ctx.beginPath();
        ctx.moveTo(104, 0);
        ctx.bezierCurveTo(38, 80, 48, 158, 120, 230);
        ctx.bezierCurveTo(174, 330, 168, 430, 104, 512);
        ctx.strokeStyle = '#c4c4c4';
        ctx.lineWidth = 6;
        ctx.stroke();
        ctx.strokeStyle = '#f2f2f2';
        ctx.lineWidth = 2.4;
        ctx.stroke();
        drawLeaf(75, 135, -0.80, 0.79);
        drawLeaf(112, 101, 0.80, 0.86);
        drawLeaf(134, 250, 0.92, 0.75);
        drawLeaf(146, 386, -0.76, 0.84);
        drawBlossom(137, 79, strand ? 0.75 : 0.90, 0.34);
        drawBlossom(73, 204, 0.57, -0.12);
        drawBlossom(201, 344, 0.64, 0.63);
        ctx.restore();
      }
      ctx.restore();
    }
  }
}

const PATTERN_DRAWERS = Object.freeze({
  fineNet: { size: 256, draw: drawFineNet },
  wideNet: { size: 256, draw: drawWideNet },
  polkaDot: { size: 256, draw: drawPolkaDot },
  verticalStripe: { size: 256, draw: drawVerticalStripe },
  lace: { size: 512, draw: drawLace },
});

/**
 * 创建按需懒加载缓存的丝袜花纹贴图库（兼容浏览器 CanvasTexture 与无 DOM 单测环境）
 * @param {object} THREE
 * @param {object} [renderer]
 */
export function createHosieryPatternLibrary(THREE, renderer = null) {
  const cache = new Map();
  const maxAniso = renderer?.capabilities?.getMaxAnisotropy?.() ?? 4;

  function getTexture(patternKey) {
    if (!patternKey || !PATTERN_DRAWERS[patternKey]) return null;
    if (cache.has(patternKey)) return cache.get(patternKey);

    const spec = PATTERN_DRAWERS[patternKey];
    const ctx = createCanvasCtx(spec.size);
    let tex;
    if (ctx) {
      spec.draw(ctx);
      tex = new THREE.CanvasTexture(ctx.canvas);
    } else {
      // 无 DOM 测试环境安全回退为 4x4 DataTexture
      const fallback = new Uint8Array(4 * 4 * 4).fill(200);
      tex = new THREE.DataTexture(fallback, 4, 4, THREE.RGBAFormat);
    }
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.anisotropy = Math.min(8, maxAniso);
    tex.needsUpdate = true;
    cache.set(patternKey, tex);
    return tex;
  }

  function dispose() {
    for (const tex of cache.values()) {
      tex.dispose?.();
    }
    cache.clear();
  }

  return { getTexture, dispose };
}
