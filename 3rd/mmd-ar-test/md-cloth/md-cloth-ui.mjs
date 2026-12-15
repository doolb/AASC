// MMD-AR 通用 MD 布料按需加载工作面板（Phase 1：Miya / 雪初音过膝袜试穿、拉扯与体表诊断）
// 职责：通过 window.DisplayMmd.getEditorBridge() 无侵入接入宿主角色，不修改正式端代码。

import { createCharacterBridge, detectClothBackend } from './md-cloth-adapter.mjs';
import { createBodyCollider } from './md-body-collider.mjs';
import { createColliderDebugOverlay } from './md-collider-debug.mjs';
import { STOCKING_HEIGHT_PRESETS } from './md-pattern-editor.mjs';
import { createGarmentRenderMesh } from './md-cloth-solver.mjs';
import { createSiwaHosierySolver } from './md-siwa-hosiery.mjs';
import {
  createCuffSkinIndentController,
  createOriginalSockController,
  createHosieryDamageMap,
  classifySmartDragIntent,
  projectScreenPointToPolylineRatio,
  shouldTearUnderPull,
} from './md-hosiery-extras.mjs';
import { SIWA_HOSIERY_STYLES, getSiwaHosieryStyle, createHosieryPatternLibrary } from './md-hosiery-styles.mjs';
import {
  LIQUID_STYLE_PRESETS,
  computeLiquidFilmDepth,
  createSurfaceLiquidSolver,
} from './md-surface-flow.mjs';
import { createMdPatternViewer } from './md-pattern-viewer.mjs';
import { createClothAudio } from './md-cloth-audio.mjs';
import { createLiquidParticles } from './md-liquid-particles.mjs';
import { initClothWasm, getActiveClothBackend } from './md-cloth-wasm.mjs';
import {
  FABRIC_MATERIAL_PALETTE,
  FUR_LENGTH_PRESETS,
  MATERIAL_ID_MAP_PRESETS,
  createBuiltinMaterialIdTexture,
  hexToLinearRgb,
  resolveClothMechanics,
  syncSceneLighting,
} from './md-material-layers.mjs';

/**
 * Three.js 在更新场景矩阵之后、收集待绘制物体之前调用场景回调。
 * 沿用宿主主相机的动画帧，避免动作先绘制、诊断层下一帧才跟上。
 */
export function attachClothFrame({ scene, camera }, tick) {
  const previous = scene.onBeforeRender;
  let lastFrame = null;
  let attached = true;
  function beforeRender(renderer, renderedScene, view, target) {
    previous?.call(this, renderer, renderedScene, view, target);
    if (!attached || view !== camera) return;
    // 同一动画帧的深度、颜色和截屏等多次绘制共享一个求解结果。
    const now = document.timeline?.currentTime ?? performance.now();
    if (now === lastFrame) return;
    lastFrame = now;
    tick(now);
  }
  scene.onBeforeRender = beforeRender;
  return () => {
    attached = false;
    if (scene.onBeforeRender === beforeRender) scene.onBeforeRender = previous;
  };
}

// 参考原 siwa 工程丝袜细分的三档网格精度（单腿无缝环形，双腿总面数 = radialSegs * heightSegs * 4）
const MESH_DENSITY_PRESETS = Object.freeze({
  low: { label: '低（2,304 面）', radialSegs: 24, heightSegs: 24 },
  medium: { label: '中（5,184 面 · 推荐）', radialSegs: 36, heightSegs: 36 },
  high: { label: '高（12,544 面 · 对齐 siwa）', radialSegs: 56, heightSegs: 56 },
});

export const MD_CLOTH_PREFS_KEY = 'aasc.mmdArTest.mdClothPrefs.v1';

export const DEFAULT_MD_CLOTH_PREFS = Object.freeze({
  worn: false,
  preset: 'overknee',
  density: 'medium',
  style: 'classic-black',
  materialId: 5,
  idMapPreset: 'none',
  color: '#16141c',
  colorOverride: false,
  denier: 100,
  matte: 57,
  stretch: 100,
  opaqueLock: false,
  furPreset: 'short',
  furLen: 10,
  gloss: 100,
  shadowStrength: 150,
  indent: 25,
  shrink: 88,
  toughness: 100,
  gesture: 'smart',
  liquidType: 'water',
  liqColor: '#c8e8ff',
  liqOpacity: 24,
  liqVol: 22,
  liqRad: 14,
  liqVisc: 1.4,
  liqTens: 0.85,
  liqAbs: 100,
  liqDry: 12,
  liqStayWet: false,
  soundEnabled: true,
  pullReflex: true,
  avoidShoe: true,
  shoeOffset: 0,
  hideOriginalSocks: true,
  backendMode: 'auto',
  editTarget: 'both',
});

function normalizeLegAppearance(raw, fallback) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const f = fallback || DEFAULT_MD_CLOTH_PREFS;
  const validStyle = SIWA_HOSIERY_STYLES.some((s) => s.key === src.style) ? src.style : f.style;
  return {
    style: validStyle,
    materialId: Math.round(clampNum(src.materialId, 0, 7, f.materialId)),
    idMapPreset: MATERIAL_ID_MAP_PRESETS[src.idMapPreset] ? src.idMapPreset : f.idMapPreset,
    color: normalizeHexColor(src.color, f.color),
    colorOverride: src.colorOverride != null ? Boolean(src.colorOverride) : Boolean(f.colorOverride),
    denier: Math.round(clampNum(src.denier, 8, 100, f.denier)),
    matte: Math.round(clampNum(src.matte, 0, 100, f.matte)),
    stretch: Math.round(clampNum(src.stretch, 0, 200, f.stretch)),
    opaqueLock: src.opaqueLock != null ? Boolean(src.opaqueLock) : Boolean(f.opaqueLock),
    furPreset: FUR_LENGTH_PRESETS[src.furPreset] ? src.furPreset : f.furPreset,
    furLen: Math.round(clampNum(src.furLen, 10, 200, f.furLen)),
    gloss: Math.round(clampNum(src.gloss, 0, 220, f.gloss)),
  };
}

function clampNum(val, min, max, fallback) {
  const n = Number(val);
  return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback;
}

function normalizeHexColor(val, fallback) {
  return typeof val === 'string' && /^#[0-9a-fA-F]{6}$/u.test(val) ? val : fallback;
}

/**
 * 规范化丝袜面板本地偏好对象，过滤非法/过时字段并补齐默认值
 */
export function normalizeMdClothPrefs(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const d = DEFAULT_MD_CLOTH_PREFS;
  const validStyle = SIWA_HOSIERY_STYLES.some((s) => s.key === src.style) ? src.style : d.style;
  const validLiquid = (src.liquidType === 'dry' || Boolean(LIQUID_STYLE_PRESETS[src.liquidType]))
    ? src.liquidType
    : d.liquidType;
  const validGesture = ['smart', 'liquid', 'none'].includes(src.gesture) ? src.gesture : d.gesture;
  const validBackend = ['auto', 'wasm-simd', 'wasm-scalar', 'js-cpu'].includes(src.backendMode)
    ? src.backendMode
    : d.backendMode;
  const validEditTarget = ['both', 'left', 'right'].includes(src.editTarget) ? src.editTarget : 'both';
  const baseAppearance = normalizeLegAppearance(src, d);
  const legPrefs = {
    left: normalizeLegAppearance(src.legPrefs?.left, baseAppearance),
    right: normalizeLegAppearance(src.legPrefs?.right, baseAppearance),
  };

  return {
    worn: Boolean(src.worn),
    preset: STOCKING_HEIGHT_PRESETS[src.preset] ? src.preset : d.preset,
    density: MESH_DENSITY_PRESETS[src.density] ? src.density : d.density,
    style: baseAppearance.style,
    materialId: baseAppearance.materialId,
    idMapPreset: baseAppearance.idMapPreset,
    color: baseAppearance.color,
    colorOverride: baseAppearance.colorOverride,
    denier: baseAppearance.denier,
    matte: baseAppearance.matte,
    stretch: baseAppearance.stretch,
    opaqueLock: baseAppearance.opaqueLock,
    furPreset: baseAppearance.furPreset,
    furLen: baseAppearance.furLen,
    gloss: baseAppearance.gloss,
    shadowStrength: Math.round(clampNum(src.shadowStrength, 0, 150, d.shadowStrength)),
    indent: Math.round(clampNum(src.indent, 0, 100, d.indent)),
    shrink: Math.round(clampNum(src.shrink, 82, 96, d.shrink)),
    toughness: Math.round(clampNum(src.toughness, 50, 200, d.toughness)),
    gesture: validGesture,
    liquidType: validLiquid,
    liqColor: normalizeHexColor(src.liqColor, d.liqColor),
    liqOpacity: Math.round(clampNum(src.liqOpacity, 5, 100, d.liqOpacity)),
    liqVol: Math.round(clampNum(src.liqVol, 4, 60, d.liqVol)),
    liqRad: Math.round(clampNum(src.liqRad, 4, 32, d.liqRad)),
    liqVisc: Number(clampNum(src.liqVisc, 0.8, 8.0, d.liqVisc).toFixed(1)),
    liqTens: Number(clampNum(src.liqTens, 0.2, 2.0, d.liqTens).toFixed(2)),
    liqAbs: Math.round(clampNum(src.liqAbs, 0, 200, d.liqAbs)),
    liqDry: Math.round(clampNum(src.liqDry, 0, 100, d.liqDry)),
    liqStayWet: Boolean(src.liqStayWet),
    soundEnabled: src.soundEnabled !== false,
    pullReflex: src.pullReflex !== false,
    avoidShoe: src.avoidShoe !== false,
    shoeOffset: Math.round(clampNum(src.shoeOffset, -10, 15, d.shoeOffset)),
    hideOriginalSocks: src.hideOriginalSocks !== false,
    backendMode: validBackend,
    editTarget: validEditTarget,
    legPrefs,
  };
}

export function loadMdClothPrefs(storage = typeof localStorage !== 'undefined' ? localStorage : null) {
  try {
    const rawText = storage?.getItem?.(MD_CLOTH_PREFS_KEY);
    if (!rawText) return { ...DEFAULT_MD_CLOTH_PREFS };
    return normalizeMdClothPrefs(JSON.parse(rawText));
  } catch {
    return { ...DEFAULT_MD_CLOTH_PREFS };
  }
}

export function saveMdClothPrefs(prefs, storage = typeof localStorage !== 'undefined' ? localStorage : null) {
  try {
    const normalized = normalizeMdClothPrefs(prefs);
    storage?.setItem?.(MD_CLOTH_PREFS_KEY, JSON.stringify(normalized));
    return normalized;
  } catch {
    return normalizeMdClothPrefs(prefs);
  }
}

/**
 * 挂载独立网页「MD布料」面板
 * @param {{ button: HTMLElement, panel: HTMLElement }} elements
 */
export function mountMdClothPanel({ button, panel }) {
  if (!button || !panel) return null;

  const paletteOptions = FABRIC_MATERIAL_PALETTE
    .map((p) => `<option value="${p.id}">${p.id}: ${p.name}</option>`)
    .join('');
  const idMapOptions = Object.entries(MATERIAL_ID_MAP_PRESETS)
    .map(([k, v]) => `<option value="${k}">${v.label}</option>`)
    .join('');
  const furPresetOptions = Object.values(FUR_LENGTH_PRESETS)
    .map((p) => `<option value="${p.key}"${p.key === 'short' ? ' selected' : ''}>${p.label}</option>`)
    .join('');
  const styleOptions = SIWA_HOSIERY_STYLES
    .map((s) => `<option value="${s.key}">${s.name}</option>`)
    .join('');
  const liquidPresetOptions = Object.values(LIQUID_STYLE_PRESETS)
    .map((l) => `<option value="${l.key}">${l.label}</option>`)
    .join('') + '<option value="dry">局部吹干（热风擦除）</option>';

  panel.innerHTML = `
    <div class="display-mmd-lighting-header">
      <strong>MD 布料（Siwa 丝袜全功能 · 分层 PBR）</strong>
      <button type="button" id="mmdArMdClothClose" aria-label="关闭MD布料面板">关闭</button>
    </div>
    <div style="display:grid;gap:8px">
      <div style="display:flex;gap:8px">
        <button type="button" id="mmdArMdClothToggleWear" style="flex:1;min-height:40px;border:1px solid #758bff88;border-radius:8px;background:#26344a80;color:#fff;cursor:pointer">穿上过膝袜</button>
        <button type="button" id="mmdArMdClothRebuild" style="min-height:40px;padding:0 12px;border:1px solid #758bff66;border-radius:8px;background:#1e293b80;color:#fff;cursor:pointer">重新量体</button>
      </div>
      <button type="button" id="mmdArMdClothTogglePattern" style="min-height:32px;border:1px solid #45e0d088;border-radius:6px;background:#192c3880;color:#d8fffa;cursor:pointer;font-size:12px">查看 2D MD 板片展开图</button>
      <label style="display:flex;justify-content:space-between;align-items:center;font-size:13px">
        <span>袜口高度</span>
        <select id="mmdArMdClothPreset" style="background:#1c2434;color:#fff;border:1px solid #758bff66;border-radius:6px;padding:4px 8px">
          <option value="calf">膝下袜</option>
          <option value="overknee" selected>过膝袜</option>
          <option value="thigh">大腿袜</option>
          <option value="pantyhose">连裤袜（含腰臀）</option>
        </select>
      </label>
      <label style="display:flex;justify-content:space-between;align-items:center;font-size:13px">
        <span>网格精度</span>
        <select id="mmdArMdClothDensity" style="background:#1c2434;color:#fff;border:1px solid #758bff66;border-radius:6px;padding:4px 8px">
          <option value="low">低（2,304 面）</option>
          <option value="medium" selected>中（5,184 面 · 推荐）</option>
          <option value="high">高（12,544 面）</option>
        </select>
      </label>
      <div style="display:flex;gap:10px;flex-wrap:wrap;font-size:12px">
        <label style="display:flex;align-items:center;gap:5px;cursor:pointer">
          <input type="checkbox" id="mmdArMdClothAvoidShoe" checked>
          <span>鞋口自动收口（不包鞋）</span>
        </label>
        <label style="display:flex;align-items:center;gap:5px;cursor:pointer">
          <input type="checkbox" id="mmdArMdClothHideOrigSocks" checked>
          <span>原袜肤色化/隐藏脚饰</span>
        </label>
      </div>
      <label style="display:flex;flex-direction:column;gap:2px;font-size:12px">
        <span style="display:flex;justify-content:space-between"><span>鞋口微调（负值更贴脚）</span><b id="mmdArMdClothShoeOffsetVal">0%</b></span>
        <input type="range" id="mmdArMdClothShoeOffset" min="-10" max="15" step="1" value="0">
      </label>
      <label style="display:flex;justify-content:space-between;align-items:center;font-size:13px">
        <span>物理加速后端</span>
        <select id="mmdArMdClothBackend" style="background:#1c2434;color:#fff;border:1px solid #758bff66;border-radius:6px;padding:4px 8px">
          <option value="auto" selected>自动（WASM SIMD 优先）</option>
          <option value="wasm-simd">WASM SIMD128</option>
          <option value="wasm-scalar">WASM Scalar</option>
          <option value="js-cpu">JS CPU（基准）</option>
        </select>
      </label>
      <div id="mmdArMdClothPerf" style="font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;line-height:1.45;padding:6px 8px;border-radius:6px;background:#101726cc;border:1px solid #758bff33;color:#b8d4ff">
        丝袜耗时：未穿上
      </div>
      <hr style="border:0;border-top:1px solid #758bff44;margin:2px 0">
      <label style="display:flex;justify-content:space-between;align-items:center;font-size:13px">
        <span>材质/款式目标</span>
        <select id="mmdArMdClothEditTarget" style="background:#1c2434;color:#8cf7e5;border:1px solid #45e0d088;border-radius:6px;padding:4px 8px">
          <option value="both" selected>双脚同步</option>
          <option value="left">仅左脚（可混搭）</option>
          <option value="right">仅右脚（可混搭）</option>
        </select>
      </label>
      <label style="display:flex;justify-content:space-between;align-items:center;font-size:13px">
        <span>丝袜款式（16款）</span>
        <select id="mmdArMdClothStyle" style="background:#1c2434;color:#fff;border:1px solid #758bff66;border-radius:6px;padding:4px 8px">
          ${styleOptions}
        </select>
      </label>
      <label style="display:flex;justify-content:space-between;align-items:center;font-size:13px">
        <span>内置材质 ID</span>
        <select id="mmdArMdClothMatId" style="background:#1c2434;color:#fff;border:1px solid #758bff66;border-radius:6px;padding:4px 8px">
          ${paletteOptions}
        </select>
      </label>
      <label style="display:grid;gap:4px;font-size:13px">
        <span>材质 ID 分区贴图</span>
        <select id="mmdArMdClothIdMapPreset" style="background:#1c2434;color:#fff;border:1px solid #758bff66;border-radius:6px;padding:4px 8px">
          ${idMapOptions}
        </select>
      </label>
      <div style="display:flex;gap:6px;align-items:center;font-size:12px">
        <label style="flex:1;display:inline-flex;align-items:center;justify-content:center;min-height:30px;border:1px solid #758bff66;border-radius:6px;background:#1e293b80;cursor:pointer">
          导入本地 ID 贴图 (PNG)
          <input id="mmdArMdClothIdMapFile" type="file" accept="image/png,image/webp,image/jpeg" hidden>
        </label>
        <button type="button" id="mmdArMdClothIdMapClear" style="min-height:30px;padding:0 10px;border:1px solid #758bff55;border-radius:6px;background:#1e293b80;color:#fff;cursor:pointer">清除</button>
      </div>
      <div style="display:flex;justify-content:space-between;align-items:center;font-size:13px">
        <span>自定义染色</span>
        <div style="display:flex;align-items:center;gap:6px">
          <input id="mmdArMdClothColor" type="color" value="#16141c" style="width:36px;height:24px;border:0;background:none;cursor:pointer">
          <label style="display:flex;align-items:center;gap:4px;font-size:12px"><input id="mmdArMdClothColorOn" type="checkbox"> 覆写</label>
        </div>
      </div>
      <label style="display:grid;gap:4px;font-size:13px">
        <span>厚度丹数：<strong id="mmdArMdClothDenierVal">20 D</strong></span>
        <input id="mmdArMdClothDenier" type="range" min="8" max="100" step="1" value="20">
      </label>
      <label style="display:grid;gap:4px;font-size:13px">
        <span>丝袜哑光度：<strong id="mmdArMdClothMatteVal">8%</strong></span>
        <input id="mmdArMdClothMatte" type="range" min="0" max="100" step="1" value="8">
      </label>
      <label style="display:grid;gap:4px;font-size:13px">
        <span>拉伸变透：<strong id="mmdArMdClothStretchVal">100%</strong></span>
        <input id="mmdArMdClothStretch" type="range" min="0" max="200" step="5" value="100">
      </label>
      <label style="display:flex;align-items:center;gap:8px;font-size:13px;cursor:pointer">
        <input id="mmdArMdClothOpaqueLock" type="checkbox">
        <span>100% 不透锁定（拉伸/薄料均不透肤）</span>
      </label>
      <label style="display:flex;justify-content:space-between;align-items:center;font-size:13px">
        <span>毛绒外扩档位</span>
        <select id="mmdArMdClothFurPreset" style="background:#1c2434;color:#fff;border:1px solid #758bff66;border-radius:6px;padding:4px 8px">
          ${furPresetOptions}
        </select>
      </label>
      <label style="display:grid;gap:4px;font-size:13px">
        <span>毛绒长度倍率：<strong id="mmdArMdClothFurLenVal">100%</strong></span>
        <input id="mmdArMdClothFurLen" type="range" min="10" max="200" step="5" value="100">
      </label>
      <label style="display:grid;gap:4px;font-size:13px">
        <span>油亮光泽：<strong id="mmdArMdClothGlossVal">100%</strong></span>
        <input id="mmdArMdClothGloss" type="range" min="0" max="220" step="5" value="100">
      </label>
      <label style="display:grid;gap:4px;font-size:13px">
        <span>丝袜阴影强度：<strong id="mmdArMdClothShadowVal">150%</strong></span>
        <input id="mmdArMdClothShadow" type="range" min="0" max="150" step="5" value="150">
      </label>
      <hr style="border:0;border-top:1px solid #758bff44;margin:2px 0">
      <label style="display:grid;gap:4px;font-size:13px">
        <span>卷边穿脱进度：<strong id="mmdArMdClothRollVal">0%</strong></span>
        <input id="mmdArMdClothRoll" type="range" min="0" max="88" step="1" value="0">
      </label>
      <label style="display:grid;gap:4px;font-size:13px">
        <span>袜口勒肉压痕：<strong id="mmdArMdClothIndentVal">25%</strong></span>
        <input id="mmdArMdClothIndent" type="range" min="0" max="100" step="5" value="25">
      </label>
      <label style="display:grid;gap:4px;font-size:13px">
        <span>预张力（越小越紧）：<strong id="mmdArMdClothShrinkVal">88%</strong></span>
        <input id="mmdArMdClothShrink" type="range" min="82" max="96" step="1" value="88">
      </label>
      <label style="display:grid;gap:4px;font-size:13px">
        <span>丝袜韧性（越高越不易拉破）：<strong id="mmdArMdClothToughVal">100%</strong></span>
        <input id="mmdArMdClothTough" type="range" min="50" max="200" step="10" value="100">
      </label>
      <label style="display:flex;justify-content:space-between;align-items:center;font-size:13px">
        <span>互动手势模式</span>
        <select id="mmdArMdClothGesture" style="background:#1c2434;color:#fff;border:1px solid #758bff66;border-radius:6px;padding:4px 8px">
          <option value="smart" selected>智能拖动（卷边 / 拉扯 / 拉破）</option>
          <option value="liquid">泼洒液体（单脚独立流淌）</option>
          <option value="none">关闭（仅旋转视角）</option>
        </select>
      </label>
      <label style="display:flex;justify-content:space-between;align-items:center;font-size:13px">
        <span>液体预设</span>
        <select id="mmdArMdClothLiquidType" style="background:#1c2434;color:#fff;border:1px solid #758bff66;border-radius:6px;padding:4px 8px">
          ${liquidPresetOptions}
        </select>
      </label>
      <div style="display:flex;justify-content:space-between;align-items:center;font-size:13px">
        <span>液体颜色</span>
        <input id="mmdArMdClothLiqColor" type="color" value="#c8e8ff" style="width:36px;height:24px;border:0;background:none;cursor:pointer">
      </div>
      <label style="display:grid;gap:4px;font-size:13px">
        <span>液体不透明度：<strong id="mmdArMdClothLiqOpacityVal">24%</strong></span>
        <input id="mmdArMdClothLiqOpacity" type="range" min="5" max="100" step="1" value="24">
      </label>
      <label style="display:grid;gap:4px;font-size:13px">
        <span>单次水量：<strong id="mmdArMdClothLiqVolVal">22</strong></span>
        <input id="mmdArMdClothLiqVol" type="range" min="4" max="60" step="2" value="22">
      </label>
      <label style="display:grid;gap:4px;font-size:13px">
        <span>落点范围：<strong id="mmdArMdClothLiqRadVal">14</strong></span>
        <input id="mmdArMdClothLiqRad" type="range" min="4" max="32" step="1" value="14">
      </label>
      <label style="display:grid;gap:4px;font-size:13px">
        <span>液体黏度（越高越厚越慢）：<strong id="mmdArMdClothLiqViscVal">1.4</strong></span>
        <input id="mmdArMdClothLiqVisc" type="range" min="0.8" max="8.0" step="0.2" value="1.4">
      </label>
      <label style="display:grid;gap:4px;font-size:13px">
        <span>表面张力（越高越聚拢）：<strong id="mmdArMdClothLiqTensVal">0.85</strong></span>
        <input id="mmdArMdClothLiqTens" type="range" min="0.2" max="2.0" step="0.05" value="0.85">
      </label>
      <label style="display:grid;gap:4px;font-size:13px">
        <span>浸透速度：<strong id="mmdArMdClothLiqAbsVal">100%</strong></span>
        <input id="mmdArMdClothLiqAbs" type="range" min="0" max="200" step="5" value="100">
      </label>
      <label style="display:grid;gap:4px;font-size:13px">
        <span>干燥速度：<strong id="mmdArMdClothLiqDryVal">12%</strong></span>
        <input id="mmdArMdClothLiqDry" type="range" min="0" max="100" step="2" value="12">
      </label>
      <label style="display:flex;align-items:center;gap:8px;font-size:13px;cursor:pointer">
        <input id="mmdArMdClothLiqStayWet" type="checkbox">
        <span>保持湿润（暂停自然干燥）</span>
      </label>
      <div style="display:flex;gap:6px">
        <button type="button" id="mmdArMdClothDrench" style="flex:1;min-height:30px;border:1px solid #758bff66;border-radius:6px;background:#1e293b80;color:#fff;cursor:pointer;font-size:12px">淋湿丝袜</button>
        <button type="button" id="mmdArMdClothDryAll" style="flex:1;min-height:30px;border:1px solid #758bff66;border-radius:6px;background:#1e293b80;color:#fff;cursor:pointer;font-size:12px">清除水分</button>
      </div>
      <div style="display:flex;gap:6px">
        <button type="button" id="mmdArMdClothUndoTear" style="flex:1;min-height:32px;border:1px solid #758bff66;border-radius:6px;background:#1e293b80;color:#fff;cursor:pointer;font-size:12px">撤销上次撕裂</button>
        <button type="button" id="mmdArMdClothRepair" style="flex:1;min-height:32px;border:1px solid #758bff66;border-radius:6px;background:#1e293b80;color:#fff;cursor:pointer;font-size:12px">一键修复丝袜</button>
      </div>
      <label style="display:flex;align-items:center;gap:8px;font-size:13px;cursor:pointer">
        <input id="mmdArMdClothSound" type="checkbox" checked>
        <span>开启交互音效与震动（拉扯/撕裂/回弹）</span>
      </label>
      <label style="display:flex;align-items:center;gap:8px;font-size:13px;cursor:pointer">
        <input id="mmdArMdClothReflex" type="checkbox" checked>
        <span>骨骼拉扯反射（生理层响应）</span>
      </label>
      <button type="button" id="mmdArMdClothResetPrefs" style="min-height:30px;border:1px solid #758bff44;border-radius:6px;background:#18213280;color:#d6deff;cursor:pointer;font-size:12px">恢复默认选项</button>
      <label style="display:flex;align-items:center;gap:8px;font-size:13px;cursor:pointer">
        <input id="mmdArMdClothDebugZones" type="checkbox">
        <span>显示通用身体分区诊断</span>
      </label>
      <p id="mmdArMdClothStatus" role="status" aria-live="polite" style="font-size:12px;margin:0;opacity:0.9">点击「穿上过膝袜」自动量体缝合</p>
    </div>
  `;

  const closeBtn = panel.querySelector('#mmdArMdClothClose');
  const wearBtn = panel.querySelector('#mmdArMdClothToggleWear');
  const rebuildBtn = panel.querySelector('#mmdArMdClothRebuild');
  const togglePatternBtn = panel.querySelector('#mmdArMdClothTogglePattern');
  const presetSel = panel.querySelector('#mmdArMdClothPreset');
  const densitySel = panel.querySelector('#mmdArMdClothDensity');
  const backendSel = panel.querySelector('#mmdArMdClothBackend');
  const perfEl = panel.querySelector('#mmdArMdClothPerf');
  const editTargetSel = panel.querySelector('#mmdArMdClothEditTarget');
  const styleSel = panel.querySelector('#mmdArMdClothStyle');
  const matIdSel = panel.querySelector('#mmdArMdClothMatId');
  const idMapPresetSel = panel.querySelector('#mmdArMdClothIdMapPreset');
  const idMapFileInput = panel.querySelector('#mmdArMdClothIdMapFile');
  const idMapClearBtn = panel.querySelector('#mmdArMdClothIdMapClear');
  const colorInput = panel.querySelector('#mmdArMdClothColor');
  const colorOnCheckbox = panel.querySelector('#mmdArMdClothColorOn');
  const denierInput = panel.querySelector('#mmdArMdClothDenier');
  const denierVal = panel.querySelector('#mmdArMdClothDenierVal');
  const matteInput = panel.querySelector('#mmdArMdClothMatte');
  const matteVal = panel.querySelector('#mmdArMdClothMatteVal');
  const stretchInput = panel.querySelector('#mmdArMdClothStretch');
  const stretchVal = panel.querySelector('#mmdArMdClothStretchVal');
  const opaqueLockCheckbox = panel.querySelector('#mmdArMdClothOpaqueLock');
  const furPresetSel = panel.querySelector('#mmdArMdClothFurPreset');
  const furLenInput = panel.querySelector('#mmdArMdClothFurLen');
  const furLenVal = panel.querySelector('#mmdArMdClothFurLenVal');
  const glossInput = panel.querySelector('#mmdArMdClothGloss');
  const glossVal = panel.querySelector('#mmdArMdClothGlossVal');
  const shadowInput = panel.querySelector('#mmdArMdClothShadow');
  const shadowVal = panel.querySelector('#mmdArMdClothShadowVal');
  const rollInput = panel.querySelector('#mmdArMdClothRoll');
  const rollVal = panel.querySelector('#mmdArMdClothRollVal');
  const indentInput = panel.querySelector('#mmdArMdClothIndent');
  const indentVal = panel.querySelector('#mmdArMdClothIndentVal');
  const shrinkInput = panel.querySelector('#mmdArMdClothShrink');
  const shrinkVal = panel.querySelector('#mmdArMdClothShrinkVal');
  const toughInput = panel.querySelector('#mmdArMdClothTough');
  const toughVal = panel.querySelector('#mmdArMdClothToughVal');
  const gestureSel = panel.querySelector('#mmdArMdClothGesture');
  const liquidTypeSel = panel.querySelector('#mmdArMdClothLiquidType');
  const liqColorInput = panel.querySelector('#mmdArMdClothLiqColor');
  const liqOpacityInput = panel.querySelector('#mmdArMdClothLiqOpacity');
  const liqOpacityVal = panel.querySelector('#mmdArMdClothLiqOpacityVal');
  const liqVolInput = panel.querySelector('#mmdArMdClothLiqVol');
  const liqVolVal = panel.querySelector('#mmdArMdClothLiqVolVal');
  const liqRadInput = panel.querySelector('#mmdArMdClothLiqRad');
  const liqRadVal = panel.querySelector('#mmdArMdClothLiqRadVal');
  const liqViscInput = panel.querySelector('#mmdArMdClothLiqVisc');
  const liqViscVal = panel.querySelector('#mmdArMdClothLiqViscVal');
  const liqTensInput = panel.querySelector('#mmdArMdClothLiqTens');
  const liqTensVal = panel.querySelector('#mmdArMdClothLiqTensVal');
  const liqAbsInput = panel.querySelector('#mmdArMdClothLiqAbs');
  const liqAbsVal = panel.querySelector('#mmdArMdClothLiqAbsVal');
  const liqDryInput = panel.querySelector('#mmdArMdClothLiqDry');
  const liqDryVal = panel.querySelector('#mmdArMdClothLiqDryVal');
  const liqStayWetCheckbox = panel.querySelector('#mmdArMdClothLiqStayWet');
  const drenchBtn = panel.querySelector('#mmdArMdClothDrench');
  const dryAllBtn = panel.querySelector('#mmdArMdClothDryAll');
  const undoTearBtn = panel.querySelector('#mmdArMdClothUndoTear');
  const repairBtn = panel.querySelector('#mmdArMdClothRepair');
  const soundCheckbox = panel.querySelector('#mmdArMdClothSound');
  const reflexCheckbox = panel.querySelector('#mmdArMdClothReflex');
  const avoidShoeCheckbox = panel.querySelector('#mmdArMdClothAvoidShoe');
  const shoeOffsetInput = panel.querySelector('#mmdArMdClothShoeOffset');
  const shoeOffsetVal = panel.querySelector('#mmdArMdClothShoeOffsetVal');
  const hideOrigSocksCheckbox = panel.querySelector('#mmdArMdClothHideOrigSocks');
  const resetPrefsBtn = panel.querySelector('#mmdArMdClothResetPrefs');
  const debugCheckbox = panel.querySelector('#mmdArMdClothDebugZones');
  const statusEl = panel.querySelector('#mmdArMdClothStatus');
  let uploadedIdImage = null;

  let active = false;
  let generation = 0;
  let lastTime = 0;
  const perfWindow = {
    frames: 0,
    totalSum: 0,
    totalPeak: 0,
    colliderSum: 0,
    solverSum: 0,
    liquidSum: 0,
    syncSum: 0,
    lastFlushAt: 0,
  };

  function resetPerfWindow(label = '丝袜耗时：未穿上') {
    perfWindow.frames = 0;
    perfWindow.totalSum = 0;
    perfWindow.totalPeak = 0;
    perfWindow.colliderSum = 0;
    perfWindow.solverSum = 0;
    perfWindow.liquidSum = 0;
    perfWindow.syncSum = 0;
    perfWindow.lastFlushAt = 0;
    if (perfEl && label != null) {
      perfEl.textContent = label;
    }
  }
  let session = null; // { editorBridge, THREE, bridge, mesh, collider, solver, legRuntimes, debugObj, hostParent, cuffIndent, patternLib }
  let activeGrab = null; // { pointerId, vertexIndex, plane, target: [x,y,z], legSide, anchorRest: [x,y,z], anchorUv: [u,v] }
  let activeSmartDrag = null; // { pointerId, intent, legSide, startX, startY, startUvY, startRoll, hit }
  let activeLiquidDrag = null; // { pointerId, lastTime, legSide }
  const tearHistorySides = []; // 记录每次撕裂归属的部位 ID，供单步撤销使用
  const clothAudio = createClothAudio({ enabled: true });

  // 挂载轻量矢量捏合手势浮标 + 实时拉扯力度条（pointer-events: none，松手自动淡出）
  let handHud = document.getElementById('mmdArMdClothHandHud');
  if (!handHud) {
    handHud = document.createElement('div');
    handHud.id = 'mmdArMdClothHandHud';
    handHud.style.cssText = 'position:fixed;left:0;top:0;z-index:9999;pointer-events:none;opacity:0;transition:opacity 0.14s ease;will-change:transform,opacity;display:flex;align-items:center;gap:8px;transform:translate3d(-999px,-999px,0)';
    handHud.innerHTML = `
      <div id="mmdArMdClothHandIcon" style="width:32px;height:32px;border-radius:50%;background:rgba(24,33,50,0.82);border:1.5px solid rgba(140,170,255,0.85);display:flex;align-items:center;justify-content:center;box-shadow:0 3px 10px rgba(0,0,0,0.35)">
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="#e8efff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M9 11V6a1.5 1.5 0 0 1 3 0v4"/>
          <path d="M12 10V5a1.5 1.5 0 0 1 3 0v5"/>
          <path d="M15 10.5V7a1.5 1.5 0 0 1 3 0v6.5a5.5 5.5 0 0 1-5.5 5.5h-1.2a5.5 5.5 0 0 1-4.8-2.8l-2-3.6a1.4 1.4 0 0 1 2.4-1.4L9 13"/>
        </svg>
      </div>
      <div style="min-width:108px;padding:5px 8px;border-radius:8px;background:rgba(18,24,38,0.86);border:1px solid rgba(125,150,255,0.55);color:#f3f6ff;font-size:12px;line-height:1.25;box-shadow:0 3px 10px rgba(0,0,0,0.35)">
        <div id="mmdArMdClothHudLabel" style="display:flex;justify-content:space-between;gap:6px;margin-bottom:4px"><span>拉扯力度</span><strong id="mmdArMdClothHudPct">0%</strong></div>
        <div style="height:5px;border-radius:999px;background:rgba(255,255,255,0.16);overflow:hidden">
          <div id="mmdArMdClothHudBar" style="height:100%;width:0%;border-radius:999px;background:linear-gradient(90deg,#6fa8ff,#a6d0ff);transition:background 0.1s ease"></div>
        </div>
      </div>
    `;
    document.body.appendChild(handHud);
  }
  const handIconEl = handHud.querySelector('#mmdArMdClothHandIcon');
  const hudLabelEl = handHud.querySelector('#mmdArMdClothHudLabel span');
  const hudPctEl = handHud.querySelector('#mmdArMdClothHudPct');
  const hudBarEl = handHud.querySelector('#mmdArMdClothHudBar');

  function updateHandHud({ visible, x = 0, y = 0, label = '拉扯力度', ratio = 0, tiltDeg = 0, hot = false }) {
    if (!visible) {
      handHud.style.opacity = '0';
      return;
    }
    const clamped = Math.max(0, Math.min(1, Number(ratio) || 0));
    const pct = Math.round(clamped * 100);
    const sc = 0.92 + clamped * 0.16;
    handHud.style.opacity = '1';
    handHud.style.transform = `translate3d(${(x + 14).toFixed(1)}px,${(y - 24).toFixed(1)}px,0)`;
    handIconEl.style.transform = `scale(${sc.toFixed(3)}) rotate(${tiltDeg.toFixed(1)}deg)`;
    handIconEl.style.borderColor = hot ? 'rgba(255,105,82,0.95)' : 'rgba(140,170,255,0.85)';
    hudLabelEl.textContent = label;
    hudPctEl.textContent = `${pct}%`;
    hudPctEl.style.color = hot ? '#ff7c66' : '#ffffff';
    hudBarEl.style.width = `${pct}%`;
    hudBarEl.style.background = hot
      ? 'linear-gradient(90deg,#ff944d,#ff4d4f)'
      : 'linear-gradient(90deg,#6fa8ff,#a6d0ff)';
  }

  const patternViewer = createMdPatternViewer();
  togglePatternBtn.addEventListener('click', () => {
    const next = !patternViewer.isVisible();
    patternViewer.setVisible(next);
    togglePatternBtn.textContent = next ? '隐藏 2D MD 板片展开图' : '查看 2D MD 板片展开图';
    if (next) patternViewer.render(session, performance.now());
  });

  function setStatus(text) {
    statusEl.textContent = text;
  }

  function setOpen(open) {
    panel.hidden = !open;
    button.setAttribute('aria-expanded', String(open));
  }

  function getHumanPhysiology() {
    if (typeof window === 'undefined') return null;
    const host = window.DisplayMmd || window.displayMmd;
    return host?.getHumanInterface?.()?.physiology || null;
  }

  function syncHumanPullReflex(input) {
    const phys = getHumanPhysiology();
    if (!phys?.setPullReflex) return;
    if (!reflexCheckbox.checked) {
      phys.clearPullReflex?.();
      return;
    }
    phys.setPullReflex(input);
  }

  function releaseSession() {
    generation++;
    session?.detachFrame?.();
    activeGrab = null;
    activeSmartDrag = null;
    activeLiquidDrag = null;
    updateHandHud({ visible: false });
    getHumanPhysiology()?.clearPullReflex?.();
    if (!session) return;
    detachPointerEvents();
    // 脱下丝袜或换角色时 100% 无损还原腿部皮肤压痕顶点与原袜/脚饰材质
    session.cuffIndent?.restore?.();
    session.originalSockCtrl?.restore?.();
    session.liquidParticles?.dispose?.();
    for (const lr of Object.values(session.legRuntimes || {})) {
      lr.damageMap?.dispose?.();
      lr.liquidSolver?.dispose?.();
      lr.renderObj?.dispose?.();
    }
    tearHistorySides.length = 0;
    session.patternLib?.dispose?.();
    session.debugObj?.dispose?.();
    session = null;
    resetPerfWindow('丝袜耗时：未穿上');
  }

  function updateWearButton() {
    wearBtn.textContent = active ? '脱下过膝袜' : '穿上过膝袜';
    wearBtn.style.borderColor = active ? '#a8bbff' : '#758bff88';
  }

  /**
   * 将当前面板的材质 ID、分区贴图、丹数、哑光与不透锁定同步到活跃 PBR 材质
   */
  let legAppearances = {
    left: normalizeLegAppearance(DEFAULT_MD_CLOTH_PREFS, DEFAULT_MD_CLOTH_PREFS),
    right: normalizeLegAppearance(DEFAULT_MD_CLOTH_PREFS, DEFAULT_MD_CLOTH_PREFS),
  };

  function readAppearanceFromUi() {
    return {
      style: styleSel.value,
      materialId: Number(matIdSel.value) || 0,
      idMapPreset: idMapPresetSel.value,
      color: colorInput.value,
      colorOverride: colorOnCheckbox.checked,
      denier: Number(denierInput.value),
      matte: Number(matteInput.value),
      stretch: Number(stretchInput.value),
      opaqueLock: opaqueLockCheckbox.checked,
      furPreset: furPresetSel.value,
      furLen: Number(furLenInput.value),
      gloss: Number(glossInput.value),
    };
  }

  function writeAppearanceToUi(app) {
    styleSel.value = app.style;
    matIdSel.value = String(app.materialId);
    idMapPresetSel.value = app.idMapPreset;
    colorInput.value = app.color;
    colorOnCheckbox.checked = app.colorOverride;
    denierInput.value = String(app.denier);
    denierVal.textContent = `${app.denier} D`;
    matteInput.value = String(app.matte);
    matteVal.textContent = `${app.matte}%`;
    stretchInput.value = String(app.stretch);
    stretchVal.textContent = `${app.stretch}%`;
    opaqueLockCheckbox.checked = app.opaqueLock;
    furPresetSel.value = app.furPreset;
    furLenInput.value = String(app.furLen);
    furLenVal.textContent = `${app.furLen}%`;
    glossInput.value = String(app.gloss);
    glossVal.textContent = `${app.gloss}%`;
  }

  function commitUiToLegAppearances() {
    const cur = readAppearanceFromUi();
    const target = editTargetSel.value;
    if (target === 'left') {
      legAppearances.left = cur;
    } else if (target === 'right') {
      legAppearances.right = cur;
    } else {
      legAppearances.left = { ...cur };
      legAppearances.right = { ...cur };
    }
  }

  function readPrefsFromUi() {
    const curApp = readAppearanceFromUi();
    return {
      worn: active,
      preset: presetSel.value,
      density: densitySel.value,
      ...curApp,
      shadowStrength: Number(shadowInput.value),
      indent: Number(indentInput.value),
      shrink: Number(shrinkInput.value),
      toughness: Number(toughInput.value),
      gesture: gestureSel.value,
      liquidType: liquidTypeSel.value,
      liqColor: liqColorInput.value,
      liqOpacity: Number(liqOpacityInput.value),
      liqVol: Number(liqVolInput.value),
      liqRad: Number(liqRadInput.value),
      liqVisc: Number(liqViscInput.value),
      liqTens: Number(liqTensInput.value),
      liqAbs: Number(liqAbsInput.value),
      liqDry: Number(liqDryInput.value),
      liqStayWet: liqStayWetCheckbox.checked,
      soundEnabled: soundCheckbox.checked,
      pullReflex: reflexCheckbox.checked,
      avoidShoe: avoidShoeCheckbox.checked,
      shoeOffset: Number(shoeOffsetInput.value),
      hideOriginalSocks: hideOrigSocksCheckbox.checked,
      backendMode: backendSel.value,
      editTarget: editTargetSel.value,
      legPrefs: {
        left: { ...legAppearances.left },
        right: { ...legAppearances.right },
      },
    };
  }

  function persistCurrentPrefs() {
    saveMdClothPrefs(readPrefsFromUi());
  }

  function applyPrefsToUi(prefs) {
    presetSel.value = prefs.preset;
    densitySel.value = prefs.density;
    editTargetSel.value = prefs.editTarget || 'both';
    legAppearances = {
      left: normalizeLegAppearance(prefs.legPrefs?.left, prefs),
      right: normalizeLegAppearance(prefs.legPrefs?.right, prefs),
    };
    const shownApp = editTargetSel.value === 'right' ? legAppearances.right : legAppearances.left;
    writeAppearanceToUi(shownApp);
    shadowInput.value = String(prefs.shadowStrength);
    shadowVal.textContent = `${prefs.shadowStrength}%`;
    indentInput.value = String(prefs.indent);
    indentVal.textContent = `${prefs.indent}%`;
    shrinkInput.value = String(prefs.shrink);
    shrinkVal.textContent = `${prefs.shrink}%`;
    toughInput.value = String(prefs.toughness);
    toughVal.textContent = `${prefs.toughness}%`;
    gestureSel.value = prefs.gesture;
    liquidTypeSel.value = prefs.liquidType;
    liqColorInput.value = prefs.liqColor;
    liqOpacityInput.value = String(prefs.liqOpacity);
    liqOpacityVal.textContent = `${prefs.liqOpacity}%`;
    liqVolInput.value = String(prefs.liqVol);
    liqVolVal.textContent = String(prefs.liqVol);
    liqRadInput.value = String(prefs.liqRad);
    liqRadVal.textContent = String(prefs.liqRad);
    liqViscInput.value = String(prefs.liqVisc);
    liqViscVal.textContent = String(prefs.liqVisc);
    liqTensInput.value = String(prefs.liqTens);
    liqTensVal.textContent = String(prefs.liqTens);
    liqAbsInput.value = String(prefs.liqAbs);
    liqAbsVal.textContent = `${prefs.liqAbs}%`;
    liqDryInput.value = String(prefs.liqDry);
    liqDryVal.textContent = `${prefs.liqDry}%`;
    liqStayWetCheckbox.checked = prefs.liqStayWet;
    soundCheckbox.checked = prefs.soundEnabled !== false;
    clothAudio.setEnabled(soundCheckbox.checked);
    reflexCheckbox.checked = prefs.pullReflex !== false;
    avoidShoeCheckbox.checked = prefs.avoidShoe !== false;
    shoeOffsetInput.value = String(prefs.shoeOffset ?? 0);
    shoeOffsetVal.textContent = `${shoeOffsetInput.value}%`;
    hideOrigSocksCheckbox.checked = prefs.hideOriginalSocks !== false;
    backendSel.value = prefs.backendMode || 'auto';
  }

  function syncRollUniforms() {
    if (!session?.solver || !session?.legRuntimes) return;
    const rolls = session.solver.getRollProgress?.() || {};
    for (const [side, lr] of Object.entries(session.legRuntimes)) {
      const u = lr?.renderObj?.material?.uniforms;
      if (!u) continue;
      const r = Math.max(0, Math.min(0.88, Number(rolls[side]) || 0));
      if (u.uCuffV) u.uCuffV.value = 1 - r;
      if (u.uRolled) u.uRolled.value = r;
    }
  }

  function projectCursorToLegRoll(legSide, clientX, clientY) {
    if (!session?.solver?.getLegSpineLocal || !session?.hostParent) return null;
    const spineLocal = session.solver.getLegSpineLocal(legSide);
    if (!spineLocal || spineLocal.length < 2) return null;
    const { THREE, editorBridge, hostParent } = session;
    const camera = editorBridge.context.camera;
    const dom = editorBridge.context.renderer?.domElement;
    if (!camera || !dom) return null;
    const rect = dom.getBoundingClientRect();
    if (rect.width <= 1 || rect.height <= 1) return null;

    hostParent.updateMatrixWorld?.(true);
    const v = new THREE.Vector3();
    const screenPts = [];
    for (let i = 0; i < spineLocal.length; i++) {
      v.set(spineLocal[i][0], spineLocal[i][1], spineLocal[i][2]);
      hostParent.localToWorld(v);
      v.project(camera);
      screenPts.push([
        rect.left + (v.x * 0.5 + 0.5) * rect.width,
        rect.top + (-v.y * 0.5 + 0.5) * rect.height,
      ]);
    }
    const ratioV = projectScreenPointToPolylineRatio(screenPts, clientX, clientY);
    if (ratioV == null || !Number.isFinite(ratioV)) return null;
    return Math.max(0, Math.min(0.88, 1 - ratioV));
  }

  function applyMaterialControls({ skipCommit = false } = {}) {
    if (!skipCommit) commitUiToLegAppearances();
    persistCurrentPrefs();
    const runtimes = Object.values(session?.legRuntimes || {});
    if (runtimes.length === 0) return;

    const indentStrength = Number(indentInput.value) / 100;
    const modelHeight = session.collider?.modelHeight || 16.5;
    const filmDepth = computeLiquidFilmDepth(Number(liqViscInput.value), Number(liqTensInput.value), modelHeight);

    session.cuffIndent?.apply?.(session.solver.getCuffStates?.(), indentStrength);

    // 将左/右脚各自独立的款式、材质 ID、毛绒、力学与流体参数分别同步（支持左右脚完全混搭）
    for (const lr of runtimes) {
      const sideApp = legAppearances[lr.id] || legAppearances.left;
      const matId = Math.max(0, Math.min(7, Number(sideApp.materialId) || 0));
      const [r, g, b] = hexToLinearRgb(sideApp.color);
      const style = getSiwaHosieryStyle(sideApp.style);
      const patTex = style.pattern ? session.patternLib?.getTexture?.(style.pattern) : null;
      const sideMechanics = resolveClothMechanics(matId, style.pattern || null);
      lr.mechanics = sideMechanics;
      session.solver?.setMechanicsProfile?.(sideMechanics, lr.id);

      const furEnabled = Boolean(uploadedIdImage)
        || sideApp.idMapPreset === 'plush-cuff-sheer'
        || (sideApp.idMapPreset === 'none' && matId === 5);

      const mat = lr.renderObj.material;
      const u = mat.uniforms;
      u.uActiveMaterialId.value = matId;
      u.uUseColorOverride.value = sideApp.colorOverride ? 1.0 : 0.0;
      u.uColorOverride.value.set(r, g, b);
      u.uUseDenierOverride.value = 1.0;
      u.uDenierOverride.value = Number(sideApp.denier);
      u.uUseMatteOverride.value = 1.0;
      u.uMatteOverride.value = Number(sideApp.matte) / 100;
      u.uStretchSenseOverride.value = Number(sideApp.stretch) / 100;
      u.uGlobalOpaqueLock.value = sideApp.opaqueLock ? 1.0 : 0.0;
      u.uGlossBoost.value = Number(sideApp.gloss) / 100;
      u.uShadowStrength.value = Number(shadowInput.value) / 100;
      u.uCuffIndentVisual.value = indentStrength;

      if (!sideApp.colorOverride && sideApp.idMapPreset === 'none' && matId === 0) {
        u.uUseColorOverride.value = 1.0;
        u.uColorOverride.value.set(style.dye[0], style.dye[1], style.dye[2]);
      }
      mat.setPatternTexture?.(patTex, style.repeat, style.cutout);

      if (uploadedIdImage) {
        const tex = new session.THREE.Texture(uploadedIdImage);
        mat.setMaterialIdTexture(tex);
      } else {
        const builtinTex = createBuiltinMaterialIdTexture(session.THREE, sideApp.idMapPreset);
        mat.setMaterialIdTexture(builtinTex);
      }

      lr.renderObj.setFurConfig?.({
        enabled: furEnabled,
        preset: sideApp.furPreset,
        lengthScale: Number(sideApp.furLen) / 100,
        modelHeight,
      });

      lr.liquidSolver.setConfig({
        color: liqColorInput.value,
        opacity: Number(liqOpacityInput.value) / 100,
        volume: Number(liqVolInput.value),
        radius: Number(liqRadInput.value),
        viscosity: Number(liqViscInput.value),
        surfaceTension: Number(liqTensInput.value),
        absorption: Number(liqAbsInput.value) / 100,
        drying: Number(liqDryInput.value) / 100,
        stayWet: liqStayWetCheckbox.checked,
      });
      lr.renderObj.syncLiquidVisuals?.(lr.liquidSolver, filmDepth);
      syncSceneLighting(mat, session.editorBridge.context.scene);
    }
  }

  /**
   * 为当前角色量体构建 BodyCollider、过膝袜裁片与求解器
   */
  async function buildForCurrentCharacter() {
    releaseSession();
    const editorBridge = window.DisplayMmd?.getEditorBridge?.();
    if (!editorBridge?.context?.THREE) {
      setStatus('未获取到角色桥接上下文，请先等待模型加载完成');
      active = false;
      updateWearButton();
      return false;
    }
    const THREE = editorBridge.context.THREE;
    const bridge = createCharacterBridge(editorBridge);
    const mesh = bridge.getPrimaryMesh();
    if (!mesh?.geometry?.attributes?.position) {
      setStatus('当前角色尚未就绪');
      active = false;
      updateWearButton();
      return false;
    }

    try {
      const buildId = generation;
      const [backendInfo, wasmInfo] = await Promise.all([
        detectClothBackend(),
        initClothWasm({ mode: backendSel.value }),
      ]);
      // 后端探测可能跨帧，切换角色、脱下或重复量体后丢弃旧请求。
      if (buildId !== generation || !active || bridge.getPrimaryMesh() !== mesh) return false;
      // 使用原 siwa 特化丝袜算法（角色局部空间 Rest Surface + 局部补丁 XPBD），零抖动且高密流畅
      const collider = createBodyCollider(bridge, { space: 'local' });
      const shrinkRatio = Number(shrinkInput.value) / 100;
      const preset = STOCKING_HEIGHT_PRESETS[presetSel.value] ? presetSel.value : 'overknee';
      const density = MESH_DENSITY_PRESETS[densitySel.value] || MESH_DENSITY_PRESETS.medium;
      const solver = createSiwaHosierySolver(collider, {
        preset,
        shrinkRatio,
        radialSegs: density.radialSegs,
        heightSegs: density.heightSegs,
        avoidShoe: avoidShoeCheckbox.checked,
        shoeOffsetRatio: Number(shoeOffsetInput.value) / 100,
      });
      const garment = solver.garment;

      // 为左脚/右脚分别创建完全独立的渲染网格、破损贴图与流体求解器（零跨脚串扰）
      const cuffIndent = createCuffSkinIndentController(mesh, collider);
      const originalSockCtrl = createOriginalSockController(mesh);
      originalSockCtrl.apply(hideOrigSocksCheckbox.checked);
      const patternLib = createHosieryPatternLibrary(THREE, editorBridge.context.renderer);
      const liquidParticles = createLiquidParticles(THREE, { color: liqColorInput.value });
      const hostParent = mesh;
      hostParent.add(liquidParticles.group);
      const legRuntimes = {};
      const parts = garment.legParts?.length
        ? garment.legParts
        : [{ id: 'left', indices: garment.indices, startVertex: 0, count: garment.vertexCount }];

      for (const part of parts) {
        const renderObj = createGarmentRenderMesh(THREE, garment, {
          name: `md-cloth-garment-${part.id}`,
          legSide: part.id,
          indices: part.indices,
          materialId: Number(matIdSel.value) || 0,
          furPreset: furPresetSel.value,
          modelHeight: collider.modelHeight,
        });
        const damageMap = createHosieryDamageMap(THREE, { width: 512, height: 768 });
        const liquidSolver = createSurfaceLiquidSolver(THREE, { width: 96, height: 144 });
        renderObj.material.setDamageTexture?.(damageMap.texture);
        renderObj.material.setLiquidTexture?.(liquidSolver.texture);
        hostParent.add(renderObj.mesh);
        legRuntimes[part.id] = {
          id: part.id,
          startVertex: part.startVertex,
          count: part.count,
          renderObj,
          damageMap,
          liquidSolver,
        };
      }

      const initRoll = Number(rollInput.value) / 100;
      if (initRoll > 0) solver.setRollProgress(initRoll, 'both');

      let debugObj = null;
      if (debugCheckbox.checked) {
        debugObj = createColliderDebugOverlay(THREE, collider, { opacity: 0.38 });
        hostParent.add(debugObj.group);
      }

      session = {
        editorBridge, THREE, bridge, mesh, collider, solver, legRuntimes, debugObj, hostParent,
        cuffIndent, originalSockCtrl, patternLib, liquidParticles,
      };
      syncRollUniforms();
      applyMaterialControls({ skipCommit: true });
      attachPointerEvents();
      lastTime = performance.now();
      session.detachFrame = attachClothFrame(editorBridge.context, tick);

      setStatus(
        `已穿上${STOCKING_HEIGHT_PRESETS[preset].label}（${garment.triCount} 面 · PBR · 实际后端 ${wasmInfo.activeBackend} / 探测 ${backendInfo.backend}）`
      );
      return true;
    } catch (error) {
      releaseSession();
      setStatus(`过膝袜装配失败：${error?.message || String(error)}`);
      active = false;
      updateWearButton();
      return false;
    }
  }

  function sampleLegPosByUv(legRuntime, u, v) {
    const g = session?.solver?.garment;
    if (!g?.uvs || !g?.positions) return null;
    const uvs = g.uvs;
    const pos = g.positions;
    const start = legRuntime.startVertex;
    const end = start + legRuntime.count;
    let bestI = start;
    let bestD = Infinity;
    const step = Math.max(1, Math.floor(legRuntime.count / 240));
    for (let i = start; i < end; i += step) {
      const du = uvs[i * 2] - u;
      const dv = uvs[i * 2 + 1] - v;
      const d = du * du + dv * dv;
      if (d < bestD) {
        bestD = d;
        bestI = i;
      }
    }
    const o = bestI * 3;
    return [pos[o], pos[o + 1], pos[o + 2]];
  }

  function tick(now) {
    if (!active || !session) return;
    if (session.bridge.getPrimaryMesh() !== session.mesh) {
      releaseSession();
      return;
    }
    const dt = Math.min(0.033, Math.max(1 / 120, (now - lastTime) / 1000));
    lastTime = now;
    try {
      const t0 = performance.now();
      session.collider.update(dt);
      const t1 = performance.now();
      session.solver.step(dt, {
        grab: activeGrab ? { vertexIndex: activeGrab.vertexIndex, target: activeGrab.target, strength: 0.65 } : null,
      });
      session.cuffIndent?.step?.(dt);
      const t2 = performance.now();
      const modelHeight = session.collider?.modelHeight || 16.5;
      let liquidMs = 0;
      let syncMs = 0;
      // 左右脚各自独立步进流体与 3D 液滴（干燥脚零计算开销）
      for (const lr of Object.values(session.legRuntimes || {})) {
        const tl0 = performance.now();
        lr.liquidSolver.step(dt, {
          modelHeight,
          sampleDropPosition: (u, v) => sampleLegPosByUv(lr, u, v),
        });
        const tl1 = performance.now();
        liquidMs += tl1 - tl0;
        const filmDepth = computeLiquidFilmDepth(
          lr.liquidSolver.config.viscosity,
          lr.liquidSolver.config.surfaceTension,
          modelHeight
        );
        lr.renderObj.syncLiquidVisuals?.(lr.liquidSolver, filmDepth);
        lr.renderObj.sync(session.editorBridge.context.scene);
        syncMs += performance.now() - tl1;
      }
      if (session.liquidParticles) {
        const tp0 = performance.now();
        session.liquidParticles.step(dt, modelHeight);
        const grabLr = activeGrab ? session.legRuntimes?.[activeGrab.legSide] : null;
        session.liquidParticles.updateBridges(
          session.solver.garment,
          grabLr?.liquidSolver || null,
          activeGrab && grabLr ? { startVertex: grabLr.startVertex, count: grabLr.count } : null,
          modelHeight
        );
        liquidMs += performance.now() - tp0;
      }
      session.debugObj?.syncFromCollider?.();
      patternViewer.render(session, now);

      // 累加分段耗时，每 250ms 批量刷新一次面板显示（面板隐藏时零 DOM 写入）
      const colliderMs = t1 - t0;
      const solverMs = t2 - t1;
      const totalMs = colliderMs + solverMs + liquidMs + syncMs;
      perfWindow.frames++;
      perfWindow.totalSum += totalMs;
      if (totalMs > perfWindow.totalPeak) perfWindow.totalPeak = totalMs;
      perfWindow.colliderSum += colliderMs;
      perfWindow.solverSum += solverMs;
      perfWindow.liquidSum += liquidMs;
      perfWindow.syncSum += syncMs;

      if (perfEl && !panel.hidden && (now - perfWindow.lastFlushAt >= 250 || perfWindow.lastFlushAt === 0)) {
        const n = Math.max(1, perfWindow.frames);
        const avgTotal = perfWindow.totalSum / n;
        const avgSolver = perfWindow.solverSum / n;
        const avgLiquid = perfWindow.liquidSum / n;
        const avgCollider = perfWindow.colliderSum / n;
        const avgSync = perfWindow.syncSum / n;
        const backendTag = getActiveClothBackend();
        perfEl.textContent =
          `耗时[${backendTag}] ${avgTotal.toFixed(2)}ms (峰 ${perfWindow.totalPeak.toFixed(2)}ms) | ` +
          `物理 ${avgSolver.toFixed(2)} · 液体 ${avgLiquid.toFixed(2)} · 碰撞 ${avgCollider.toFixed(2)} · 同步 ${avgSync.toFixed(2)}`;
        perfWindow.frames = 0;
        perfWindow.totalSum = 0;
        perfWindow.totalPeak = 0;
        perfWindow.colliderSum = 0;
        perfWindow.solverSum = 0;
        perfWindow.liquidSum = 0;
        perfWindow.syncSum = 0;
        perfWindow.lastFlushAt = now;
      }
    } catch (error) {
      setStatus(`布料步进异常已停止：${error?.message || String(error)}`);
      active = false;
      updateWearButton();
      releaseSession();
      return;
    }
  }

  function screenToWorldRay(event) {
    const { THREE, editorBridge } = session;
    const dom = editorBridge.context.renderer.domElement;
    const rect = dom.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((event.clientX - rect.left) / rect.width) * 2 - 1,
      -((event.clientY - rect.top) / rect.height) * 2 + 1
    );
    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(ndc, editorBridge.context.camera);
    return raycaster;
  }

  function findNearestLegVertex(legRuntime, localPoint) {
    const pos = session.solver.garment.positions;
    const start = legRuntime.startVertex;
    const end = start + legRuntime.count;
    let bestV = -1;
    let bestDistSq = Infinity;
    for (let i = start; i < end; i++) {
      const o = i * 3;
      const dSq = (pos[o] - localPoint.x) ** 2 + (pos[o + 1] - localPoint.y) ** 2 + (pos[o + 2] - localPoint.z) ** 2;
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        bestV = i;
      }
    }
    return bestV;
  }

  function intersectLegMeshes(raycaster) {
    const meshes = Object.values(session?.legRuntimes || {}).map((lr) => lr.renderObj.mesh);
    return raycaster.intersectObjects(meshes, false);
  }

  function startLegGrab(pointerId, legSide, hit) {
    const lr = session.legRuntimes[legSide];
    if (!lr) return;
    const { THREE, editorBridge, hostParent } = session;
    const localPoint = hostParent.worldToLocal(hit.point.clone());
    const bestV = findNearestLegVertex(lr, localPoint);
    if (bestV < 0) return;
    const camDir = new THREE.Vector3();
    editorBridge.context.camera.getWorldDirection(camDir);
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(camDir.negate(), hit.point);
    const rest = session.solver.garment.restPositions;
    const o = bestV * 3;
    activeGrab = {
      pointerId,
      legSide,
      vertexIndex: bestV,
      plane,
      target: [localPoint.x, localPoint.y, localPoint.z],
      anchorRest: [rest[o], rest[o + 1], rest[o + 2]],
      anchorUv: [hit.uv?.x ?? 0.5, hit.uv?.y ?? 0.5],
    };
  }

  function emitSprayFromCameraToHit(hit, lr) {
    if (!session?.liquidParticles || !hit?.point || !lr) return;
    const { THREE, editorBridge, hostParent, collider } = session;
    const camPos = editorBridge.context.camera.position.clone();
    const hitLocal = hostParent.worldToLocal(hit.point.clone());
    const camLocal = hostParent.worldToLocal(camPos);
    // 从镜头前方偏下位置发射液柱粒子束指向丝袜命中点
    const originLocal = camLocal.clone().lerp(hitLocal, 0.42);
    originLocal.y -= (collider?.modelHeight || 16.5) * 0.04;
    session.liquidParticles.emitSpray(
      [originLocal.x, originLocal.y, originLocal.z],
      [hitLocal.x, hitLocal.y, hitLocal.z],
      {
        color: lr.liquidSolver.config.color,
        opacity: lr.liquidSolver.config.opacity,
        modelHeight: collider?.modelHeight || 16.5,
        count: 10,
      }
    );
  }

  function onPointerDown(event) {
    const mode = gestureSel.value;
    if (!active || !session || mode === 'none' || event.button !== 0) return;
    const raycaster = screenToWorldRay(event);
    const hits = intersectLegMeshes(raycaster);
    if (!hits.length) return;

    const hit = hits[0];
    const legSide = hit.object?.userData?.legSide || 'left';
    const lr = session.legRuntimes[legSide];
    if (!lr) return;

    event.stopPropagation();

    if (mode === 'liquid') {
      if (hit.uv) {
        const tool = liquidTypeSel.value === 'dry'
          ? 'dry'
          : (LIQUID_STYLE_PRESETS[liquidTypeSel.value]?.tool || 'water');
        lr.liquidSolver.splash(hit.uv.x, hit.uv.y, { type: tool });
        if (tool !== 'dry') emitSprayFromCameraToHit(hit, lr);
      }
      activeLiquidDrag = { pointerId: event.pointerId, lastTime: performance.now(), legSide };
      return;
    }

    // 智能拖动模式：根据落点（袜口 vs 袜身）+ 拖动方向 + 拉扯张力自动分流卷边 / 拉扯 / 拉破
    const curRoll = session.solver.getRollProgress?.()[legSide] ?? 0;
    activeSmartDrag = {
      pointerId: event.pointerId,
      intent: 'pending',
      legSide,
      startX: event.clientX,
      startY: event.clientY,
      startUvY: hit.uv?.y ?? 0.5,
      startRoll: curRoll,
      cuffV: 1 - curRoll,
      hit,
    };
  }

  function onPointerMove(event) {
    if (!session) return;

    // 1. 智能拖动状态机（pending -> roll 单脚卷边 | grab 单脚拉扯 -> 超韧性自动撕裂）
    if (activeSmartDrag && event.pointerId === activeSmartDrag.pointerId) {
      event.stopPropagation();
      const dx = event.clientX - activeSmartDrag.startX;
      const dy = event.clientY - activeSmartDrag.startY;
      if (activeSmartDrag.intent === 'pending') {
        const nextIntent = classifySmartDragIntent({
          startUvY: activeSmartDrag.startUvY,
          cuffV: activeSmartDrag.cuffV,
          dx,
          dy,
        });
        if (nextIntent === 'pending') return;
        activeSmartDrag.intent = nextIntent;
        if (nextIntent === 'grab') {
          startLegGrab(event.pointerId, activeSmartDrag.legSide, activeSmartDrag.hit);
        }
      }

      if (activeSmartDrag.intent === 'roll') {
        const projectedRoll = projectCursorToLegRoll(activeSmartDrag.legSide, event.clientX, event.clientY);
        const nextRoll = projectedRoll != null
          ? projectedRoll
          : Math.max(0, Math.min(0.88, activeSmartDrag.startRoll + dy / 250));
        session.solver.setRollProgress(nextRoll, activeSmartDrag.legSide, {
          dragU: activeSmartDrag.hit?.uv?.x,
        });
        syncRollUniforms();
        const pct = Math.round(nextRoll * 100);
        rollInput.value = String(pct);
        rollVal.textContent = `${pct}%`;
        session.cuffIndent?.apply?.(session.solver.getCuffStates?.(), Number(indentInput.value) / 100);
        const sideLabel = activeSmartDrag.legSide === 'left' ? '左脚卷边' : '右脚卷边';
        updateHandHud({
          visible: true,
          x: event.clientX,
          y: event.clientY,
          label: sideLabel,
          ratio: nextRoll / 0.88,
          tiltDeg: Math.max(-18, Math.min(18, dy * 0.12)),
          hot: false,
        });
        return;
      }

      if (activeSmartDrag.intent === 'grab' && activeGrab) {
        const { THREE, hostParent } = session;
        const raycaster = screenToWorldRay(event);
        const hitWorld = new THREE.Vector3();
        if (raycaster.ray.intersectPlane(activeGrab.plane, hitWorld)) {
          const localPt = hostParent.worldToLocal(hitWorld);
          activeGrab.target = [localPt.x, localPt.y, localPt.z];
          // 实时计算拉扯力度占比（0..1）并驱动手势浮标与临界橙红警示
          const pullDist = Math.hypot(
            localPt.x - activeGrab.anchorRest[0],
            localPt.y - activeGrab.anchorRest[1],
            localPt.z - activeGrab.anchorRest[2]
          );
          const modelHeight = session.collider?.modelHeight || 16.5;
          const lr = session.legRuntimes[activeGrab.legSide];
          const sideApp = legAppearances[activeGrab.legSide] || legAppearances.left;
          const mech = lr?.mechanics || resolveClothMechanics(sideApp.materialId, null);
          const toughness = (Number(toughInput.value) / 100) * (mech.toughnessScale ?? 1.0);
          // 检测已有破洞边缘应力：顺着原裂口拉扯更容易二次撕大
          const edgeStress = lr?.damageMap?.sampleEdgeStress?.(activeGrab.anchorUv[0], activeGrab.anchorUv[1]) || 0;
          const tearThreshold = Math.max(1e-4, modelHeight * 0.075 * toughness * (1 - 0.45 * edgeStress));
          const tension = Math.max(0, Math.min(1, pullDist / tearThreshold));
          clothAudio.drag(Math.min(1, Math.hypot(dx, dy) / 140), tension, {
            denier: Number(sideApp.denier),
            kind: mech.audioKind || 'nylon',
          });
          syncHumanPullReflex({ active: true, side: activeGrab.legSide, tension });
          updateHandHud({
            visible: true,
            x: event.clientX,
            y: event.clientY,
            label: tension >= 0.72 ? '即将撕裂' : '拉扯力度',
            ratio: tension,
            tiltDeg: Math.max(-22, Math.min(22, -dy * 0.14)),
            hot: tension >= 0.72,
          });
          if (shouldTearUnderPull({ pullDistance: pullDist, modelHeight, toughness, edgeStress })) {
            if (lr) {
              lr.damageMap.addSnagOrTear(activeGrab.anchorUv[0], activeGrab.anchorUv[1], {
                radius: 0.036,
                edgeStress,
                pullY: Math.max(-1, Math.min(1, -dy / 160)),
              });
              tearHistorySides.push(activeGrab.legSide);
              clothAudio.tear();
              const sideLabel = activeGrab.legSide === 'left' ? '左脚' : (activeGrab.legSide === 'right' ? '右脚' : '腰臀');
              const stats = lr.damageMap.getDamageStats();
              setStatus(`${sideLabel}丝袜受力撕裂（共 ${stats.tearCount} 处破洞，可撤销或一键修复）`);
            }
            session.cuffIndent?.triggerBounce?.({
              legSide: activeGrab.legSide,
              center: activeGrab.anchorRest,
              amplitude: modelHeight * 0.0046,
            });
            syncHumanPullReflex({ active: false, side: activeGrab.legSide, tension: 0, tearPulse: true });
            activeGrab = null;
            activeSmartDrag = null;
            updateHandHud({ visible: false });
          }
        }
      }
      return;
    }

    // 2. 单脚泼洒液体连续流淌
    if (activeLiquidDrag && event.pointerId === activeLiquidDrag.pointerId) {
      event.stopPropagation();
      const now = performance.now();
      if (now - activeLiquidDrag.lastTime < 45) return;
      const raycaster = screenToWorldRay(event);
      const hits = intersectLegMeshes(raycaster);
      if (hits.length && hits[0].uv) {
        const side = hits[0].object?.userData?.legSide || activeLiquidDrag.legSide;
        const lr = session.legRuntimes[side];
        const tool = liquidTypeSel.value === 'dry'
          ? 'dry'
          : (LIQUID_STYLE_PRESETS[liquidTypeSel.value]?.tool || 'water');
        lr?.liquidSolver?.splash?.(hits[0].uv.x, hits[0].uv.y, { type: tool });
        if (tool !== 'dry') emitSprayFromCameraToHit(hits[0], lr);
        activeLiquidDrag.lastTime = now;
      }
    }
  }

  function onPointerUp(event) {
    if (activeGrab && event.pointerId === activeGrab.pointerId) {
      // 松手弹回瞬间触发对应腿部软肉受压回弹脉冲（力度随拉离距离缩放）
      const modelHeight = session?.collider?.modelHeight || 16.5;
      const pullDist = Math.hypot(
        activeGrab.target[0] - activeGrab.anchorRest[0],
        activeGrab.target[1] - activeGrab.anchorRest[1],
        activeGrab.target[2] - activeGrab.anchorRest[2]
      );
      if (pullDist > modelHeight * 0.012) {
        const liftRatio = Math.min(1, pullDist / (modelHeight * 0.09));
        clothAudio.snap(liftRatio);
        const amp = Math.min(modelHeight * 0.0048, pullDist * 0.065);
        session?.cuffIndent?.triggerBounce?.({
          legSide: activeGrab.legSide,
          center: activeGrab.anchorRest,
          amplitude: amp,
        });
      } else {
        clothAudio.stopDrag();
      }
      syncHumanPullReflex({ active: false, side: activeGrab.legSide, tension: 0 });
      activeGrab = null;
    }
    if (activeSmartDrag && event.pointerId === activeSmartDrag.pointerId) activeSmartDrag = null;
    if (activeLiquidDrag && event.pointerId === activeLiquidDrag.pointerId) activeLiquidDrag = null;
    updateHandHud({ visible: false });
  }

  function attachPointerEvents() {
    const dom = session?.editorBridge?.context?.renderer?.domElement;
    if (!dom) return;
    dom.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('pointermove', onPointerMove, true);
    window.addEventListener('pointerup', onPointerUp, true);
    window.addEventListener('pointercancel', onPointerUp, true);
    window.addEventListener('blur', onPointerUp);
  }

  function detachPointerEvents() {
    const dom = session?.editorBridge?.context?.renderer?.domElement;
    if (dom) dom.removeEventListener('pointerdown', onPointerDown, true);
    window.removeEventListener('pointermove', onPointerMove, true);
    window.removeEventListener('pointerup', onPointerUp, true);
    window.removeEventListener('pointercancel', onPointerUp, true);
    window.removeEventListener('blur', onPointerUp);
  }

  closeBtn.addEventListener('click', () => setOpen(false));
  panel.addEventListener('click', (e) => e.stopPropagation());
  button.addEventListener('click', (e) => {
    e.stopPropagation();
    setOpen(panel.hidden);
  });

  wearBtn.addEventListener('click', async () => {
    active = !active;
    updateWearButton();
    persistCurrentPrefs();
    if (active) {
      await buildForCurrentCharacter();
    } else {
      releaseSession();
      setStatus('已脱下过膝袜并释放资源');
    }
  });

  rebuildBtn.addEventListener('click', async () => {
    if (!active) {
      active = true;
      updateWearButton();
    }
    persistCurrentPrefs();
    await buildForCurrentCharacter();
  });

  presetSel.addEventListener('change', persistCurrentPrefs);
  densitySel.addEventListener('change', persistCurrentPrefs);
  gestureSel.addEventListener('change', persistCurrentPrefs);

  shrinkInput.addEventListener('input', () => {
    shrinkVal.textContent = `${shrinkInput.value}%`;
    persistCurrentPrefs();
  });
  toughInput.addEventListener('input', () => {
    toughVal.textContent = `${toughInput.value}%`;
    persistCurrentPrefs();
  });

  editTargetSel.addEventListener('change', () => {
    const t = editTargetSel.value;
    if (t === 'left' || t === 'right') {
      writeAppearanceToUi(legAppearances[t]);
      persistCurrentPrefs();
      setStatus(`已切换编辑目标：仅${t === 'left' ? '左脚' : '右脚'}（另一脚保持不变）`);
    } else {
      commitUiToLegAppearances();
      applyMaterialControls({ skipCommit: true });
      setStatus('已切换编辑目标：双脚同步');
    }
  });
  styleSel.addEventListener('change', () => {
    const s = getSiwaHosieryStyle(styleSel.value);
    matIdSel.value = '0';
    denierInput.value = String(s.denier);
    denierVal.textContent = `${s.denier} D`;
    matteInput.value = String(Math.round(s.matte * 100));
    matteVal.textContent = `${Math.round(s.matte * 100)}%`;
    const gPct = Math.round(s.gloss * 100);
    glossInput.value = String(gPct);
    glossVal.textContent = `${gPct}%`;
    colorOnCheckbox.checked = false;
    opaqueLockCheckbox.checked = false;
    applyMaterialControls();
    setStatus(`已切换丝袜款式：${s.name}`);
  });

  matIdSel.addEventListener('change', () => {
    const p = FABRIC_MATERIAL_PALETTE[Number(matIdSel.value) || 0] || FABRIC_MATERIAL_PALETTE[0];
    denierInput.value = String(p.denier);
    denierVal.textContent = `${p.denier} D`;
    matteInput.value = String(Math.round(p.matte * 100));
    matteVal.textContent = `${Math.round(p.matte * 100)}%`;
    opaqueLockCheckbox.checked = Boolean(p.opaqueLock);
    applyMaterialControls();
  });

  idMapPresetSel.addEventListener('change', () => {
    uploadedIdImage = null;
    idMapFileInput.value = '';
    applyMaterialControls();
  });

  idMapFileInput.addEventListener('change', async () => {
    const file = idMapFileInput.files?.[0];
    if (!file) return;
    try {
      const bitmap = await createImageBitmap(file);
      uploadedIdImage = bitmap;
      idMapPresetSel.value = 'none';
      applyMaterialControls();
      setStatus(`已载入自定义材质 ID 贴图：${file.name}`);
    } catch (error) {
      setStatus(`材质 ID 贴图解析失败：${error?.message || String(error)}`);
    }
  });

  idMapClearBtn.addEventListener('click', () => {
    uploadedIdImage = null;
    idMapFileInput.value = '';
    idMapPresetSel.value = 'none';
    applyMaterialControls();
    setStatus('已清除材质 ID 贴图，恢复单一材质');
  });

  for (const el of [colorInput, colorOnCheckbox, opaqueLockCheckbox]) {
    el.addEventListener('change', applyMaterialControls);
  }
  denierInput.addEventListener('input', () => {
    denierVal.textContent = `${denierInput.value} D`;
    applyMaterialControls();
  });
  matteInput.addEventListener('input', () => {
    matteVal.textContent = `${matteInput.value}%`;
    applyMaterialControls();
  });
  stretchInput.addEventListener('input', () => {
    stretchVal.textContent = `${stretchInput.value}%`;
    applyMaterialControls();
  });
  furPresetSel.addEventListener('change', applyMaterialControls);
  furLenInput.addEventListener('input', () => {
    furLenVal.textContent = `${furLenInput.value}%`;
    applyMaterialControls();
  });
  glossInput.addEventListener('input', () => {
    glossVal.textContent = `${glossInput.value}%`;
    applyMaterialControls();
  });
  shadowInput.addEventListener('input', () => {
    shadowVal.textContent = `${shadowInput.value}%`;
    applyMaterialControls();
  });
  liquidTypeSel.addEventListener('change', () => {
    const p = LIQUID_STYLE_PRESETS[liquidTypeSel.value];
    if (p) {
      liqColorInput.value = p.color;
      liqOpacityInput.value = String(Math.round(p.opacity * 100));
      liqOpacityVal.textContent = `${Math.round(p.opacity * 100)}%`;
      liqVolInput.value = String(p.volume);
      liqVolVal.textContent = String(p.volume);
      liqRadInput.value = String(p.radius);
      liqRadVal.textContent = String(p.radius);
      liqViscInput.value = String(p.viscosity);
      liqViscVal.textContent = String(p.viscosity);
      liqTensInput.value = String(p.surfaceTension);
      liqTensVal.textContent = String(p.surfaceTension);
      liqAbsInput.value = String(Math.round(p.absorption * 100));
      liqAbsVal.textContent = `${Math.round(p.absorption * 100)}%`;
      liqDryInput.value = String(Math.round(p.drying * 100));
      liqDryVal.textContent = `${Math.round(p.drying * 100)}%`;
      applyMaterialControls();
      setStatus(`已切换液体预设：${p.label}`);
    }
  });
  for (const [inp, valEl, suffix] of [
    [liqOpacityInput, liqOpacityVal, '%'],
    [liqVolInput, liqVolVal, ''],
    [liqRadInput, liqRadVal, ''],
    [liqViscInput, liqViscVal, ''],
    [liqTensInput, liqTensVal, ''],
    [liqAbsInput, liqAbsVal, '%'],
    [liqDryInput, liqDryVal, '%'],
  ]) {
    inp.addEventListener('input', () => {
      valEl.textContent = `${inp.value}${suffix}`;
      applyMaterialControls();
    });
  }
  liqColorInput.addEventListener('input', applyMaterialControls);
  liqStayWetCheckbox.addEventListener('change', applyMaterialControls);
  drenchBtn.addEventListener('click', () => {
    if (!session?.legRuntimes) return;
    const p = LIQUID_STYLE_PRESETS[liquidTypeSel.value] || LIQUID_STYLE_PRESETS.water;
    applyMaterialControls();
    for (const lr of Object.values(session.legRuntimes)) {
      lr.liquidSolver.drenchAll(p.tool, 1.0);
    }
    setStatus(`已淋洒双脚：${p.label}`);
  });
  dryAllBtn.addEventListener('click', () => {
    if (!session?.legRuntimes) return;
    for (const lr of Object.values(session.legRuntimes)) {
      lr.liquidSolver.dryAll();
      lr.renderObj.syncLiquidVisuals?.(lr.liquidSolver, 0);
    }
    setStatus('已清除双脚丝袜表面水分与液滴');
  });
  rollInput.addEventListener('input', () => {
    rollVal.textContent = `${rollInput.value}%`;
    if (!session) return;
    session.solver.setRollProgress(Number(rollInput.value) / 100, 'both');
    syncRollUniforms();
    session.cuffIndent?.apply?.(session.solver.getCuffStates?.(), Number(indentInput.value) / 100);
  });
  indentInput.addEventListener('input', () => {
    indentVal.textContent = `${indentInput.value}%`;
    applyMaterialControls();
  });
  undoTearBtn.addEventListener('click', () => {
    if (!session?.legRuntimes) return;
    while (tearHistorySides.length > 0) {
      const side = tearHistorySides.pop();
      if (session.legRuntimes[side]?.damageMap?.undoLastTear?.()) {
        setStatus('已撤销最近一次撕裂');
        return;
      }
    }
    setStatus('当前没有可撤销的撕裂记录');
  });
  soundCheckbox.addEventListener('change', () => {
    clothAudio.setEnabled(soundCheckbox.checked);
    persistCurrentPrefs();
  });
  avoidShoeCheckbox.addEventListener('change', () => {
    persistCurrentPrefs();
    if (active) void rebuildActiveGarment();
  });
  shoeOffsetInput.addEventListener('input', () => {
    shoeOffsetVal.textContent = `${shoeOffsetInput.value}%`;
  });
  shoeOffsetInput.addEventListener('change', () => {
    shoeOffsetVal.textContent = `${shoeOffsetInput.value}%`;
    persistCurrentPrefs();
    if (active) void rebuildActiveGarment();
  });
  hideOrigSocksCheckbox.addEventListener('change', () => {
    session?.originalSockCtrl?.apply?.(hideOrigSocksCheckbox.checked);
    persistCurrentPrefs();
  });
  reflexCheckbox.addEventListener('change', () => {
    if (!reflexCheckbox.checked) {
      getHumanPhysiology()?.clearPullReflex?.();
    }
    persistCurrentPrefs();
  });
  backendSel.addEventListener('change', async () => {
    persistCurrentPrefs();
    const info = await initClothWasm({ mode: backendSel.value });
    resetPerfWindow(active ? `耗时[${info.activeBackend}] 采样中…` : '丝袜耗时：未穿上');
    setStatus(`物理加速后端已切换：${info.activeBackend}（${info.reason}）`);
  });
  repairBtn.addEventListener('click', () => {
    if (!session) return;
    for (const lr of Object.values(session.legRuntimes || {})) {
      lr.damageMap?.repairAll?.();
    }
    tearHistorySides.length = 0;
    session.solver.setRollProgress(0, 'both');
    rollInput.value = '0';
    rollVal.textContent = '0%';
    session.cuffIndent?.apply?.(session.solver.getCuffStates?.(), Number(indentInput.value) / 100);
    setStatus('已修复双脚全部破洞/抽丝并拉直袜筒');
  });

  debugCheckbox.addEventListener('change', () => {
    if (!session) return;
    if (debugCheckbox.checked && !session.debugObj) {
      session.debugObj = createColliderDebugOverlay(session.THREE, session.collider, { opacity: 0.38 });
      session.hostParent.add(session.debugObj.group);
    } else if (!debugCheckbox.checked && session.debugObj) {
      session.debugObj.dispose();
      session.debugObj = null;
    }
  });

  resetPrefsBtn.addEventListener('click', () => {
    try {
      localStorage.removeItem(MD_CLOTH_PREFS_KEY);
    } catch {
      // 忽略无痕模式存储限制
    }
    uploadedIdImage = null;
    idMapFileInput.value = '';
    applyPrefsToUi(DEFAULT_MD_CLOTH_PREFS);
    applyMaterialControls();
    setStatus('已恢复默认丝袜选项');
  });

  document.addEventListener('mmd-ar-character-loaded', () => {
    if (active) {
      buildForCurrentCharacter();
    } else {
      releaseSession();
    }
  });

  // 挂载时自动恢复上次保存的丝袜选项；若上次处于穿着状态则自动穿上
  const savedPrefs = loadMdClothPrefs();
  applyPrefsToUi(savedPrefs);
  setOpen(true);
  if (savedPrefs.worn) {
    active = true;
    updateWearButton();
    buildForCurrentCharacter();
  }
  return { releaseSession };
}
