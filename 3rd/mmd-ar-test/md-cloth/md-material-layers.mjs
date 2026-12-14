// MMD-AR 通用 MD 布料透视分层 PBR 与 Material ID 贴图查表模块（纯 ESM，Three.js r160 兼容）
// 职责：内置 8 组面料参数表（ID 0..7），支持通过 NearestFilter 材质 ID 贴图逐像素切换材质，
// 实时联动 SurfaceState（stretch 拉伸变透、airGap 离肤变化）及 mmd-ar-test 场景主/补/环境光。

// 内置 8 槽材质调色板（ID 0..7，对齐原 siwa profiles.js 物理光学参数 + 差异化拉扯力学参数）
export const FABRIC_MATERIAL_PALETTE = Object.freeze([
  Object.freeze({
    id: 0, key: 'sheer-black', name: '黑丝 · 20D',
    color: [0.06, 0.055, 0.07], denier: 20, roughness: 0.46, matte: 0.08,
    sheen: 0.42, ior: 1.52, direction: 0.72, stretchSense: 1.0, airGapSense: 0.55, opaqueLock: false,
    mechanics: Object.freeze({ complianceScale: 1.08, maxPullScale: 1.05, toughnessScale: 0.92, reboundScale: 1.12, audioKind: 'nylon' }),
  }),
  Object.freeze({
    id: 1, key: 'white-nylon', name: '白色尼龙 · 64D',
    color: [0.92, 0.90, 0.89], denier: 64, roughness: 0.52, matte: 0.64,
    sheen: 0.58, ior: 1.52, direction: 0.72, stretchSense: 1.0, airGapSense: 0.55, opaqueLock: false,
    mechanics: Object.freeze({ complianceScale: 1.0, maxPullScale: 1.0, toughnessScale: 1.08, reboundScale: 1.06, audioKind: 'nylon' }),
  }),
  Object.freeze({
    id: 2, key: 'silk', name: '丝绸 · 82D',
    color: [0.16, 0.14, 0.22], denier: 82, roughness: 0.34, matte: 0.08,
    sheen: 0.47, ior: 1.54, direction: 0.96, stretchSense: 0.5, airGapSense: 0.3, opaqueLock: false,
    mechanics: Object.freeze({ complianceScale: 0.92, maxPullScale: 0.88, toughnessScale: 0.85, reboundScale: 0.95, audioKind: 'nylon' }),
  }),
  Object.freeze({
    id: 3, key: 'cotton', name: '棉布 · 100D',
    color: [0.14, 0.14, 0.16], denier: 100, roughness: 0.84, matte: 0.81,
    sheen: 0.65, ior: 1.53, direction: 0.26, stretchSense: 0.3, airGapSense: 0.2, opaqueLock: false,
    mechanics: Object.freeze({ complianceScale: 0.60, maxPullScale: 0.72, toughnessScale: 1.45, reboundScale: 0.76, audioKind: 'cotton' }),
  }),
  Object.freeze({
    id: 4, key: 'wool', name: '毛线 · 100D',
    color: [0.22, 0.20, 0.24], denier: 100, roughness: 0.78, matte: 0.63,
    sheen: 0.81, ior: 1.55, direction: 0.48, stretchSense: 0.4, airGapSense: 0.25, opaqueLock: false,
    mechanics: Object.freeze({ complianceScale: 0.72, maxPullScale: 0.80, toughnessScale: 1.40, reboundScale: 0.72, audioKind: 'cotton' }),
  }),
  Object.freeze({
    id: 5, key: 'plush', name: '毛绒 · 100D',
    color: [0.85, 0.80, 0.83], denier: 100, roughness: 0.86, matte: 0.57,
    sheen: 0.98, ior: 1.54, direction: 0.38, stretchSense: 0.2, airGapSense: 0.15, opaqueLock: false,
    mechanics: Object.freeze({ complianceScale: 0.64, maxPullScale: 0.74, toughnessScale: 1.50, reboundScale: 0.74, audioKind: 'cotton' }),
  }),
  Object.freeze({
    id: 6, key: 'leather', name: '皮革 · 100D',
    color: [0.09, 0.08, 0.09], denier: 100, roughness: 0.40, matte: 0.12,
    sheen: 0.09, ior: 1.50, direction: 0.14, stretchSense: 0.0, airGapSense: 0.0, opaqueLock: true,
    mechanics: Object.freeze({ complianceScale: 0.28, maxPullScale: 0.42, toughnessScale: 2.10, reboundScale: 0.82, audioKind: 'heavy' }),
  }),
  Object.freeze({
    id: 7, key: 'latex', name: '乳胶 · 100D',
    color: [0.07, 0.07, 0.08], denier: 100, roughness: 0.17, matte: 0.0,
    sheen: 0.0, ior: 1.51, direction: 0.0, stretchSense: 0.0, airGapSense: 0.0, opaqueLock: true,
    mechanics: Object.freeze({ complianceScale: 1.18, maxPullScale: 1.22, toughnessScale: 1.65, reboundScale: 1.25, audioKind: 'heavy' }),
  }),
]);

// 花纹/条纹各向异性力学修正（竖条纹经向加硬/纬向易撑开，渔网剪切柔顺，蕾丝略降韧性）
export const PATTERN_MECHANICS_MODIFIERS = Object.freeze({
  solid: Object.freeze({ warpScale: 1.0, weftScale: 1.0, shearScale: 1.0, maxPullScale: 1.0, toughnessScale: 1.0 }),
  verticalStripe: Object.freeze({ warpScale: 0.55, weftScale: 1.35, shearScale: 1.0, maxPullScale: 1.04, toughnessScale: 1.08 }),
  fineNet: Object.freeze({ warpScale: 1.15, weftScale: 1.20, shearScale: 1.60, maxPullScale: 1.16, toughnessScale: 0.92 }),
  wideNet: Object.freeze({ warpScale: 1.20, weftScale: 1.25, shearScale: 1.75, maxPullScale: 1.22, toughnessScale: 0.88 }),
  polkaDot: Object.freeze({ warpScale: 0.95, weftScale: 0.98, shearScale: 1.0, maxPullScale: 1.0, toughnessScale: 1.04 }),
  lace: Object.freeze({ warpScale: 0.90, weftScale: 1.05, shearScale: 1.20, maxPullScale: 1.06, toughnessScale: 0.88 }),
});

/**
 * 合并材质 ID 与花纹类型生成综合拉扯力学配置
 * @param {number} materialId 0..7
 * @param {string|null} [patternKind] 'verticalStripe' | 'fineNet' | 'wideNet' | 'polkaDot' | 'lace' | null
 */
export function resolveClothMechanics(materialId = 0, patternKind = null) {
  const slot = FABRIC_MATERIAL_PALETTE[Math.max(0, Math.min(7, Math.round(Number(materialId) || 0)))] || FABRIC_MATERIAL_PALETTE[0];
  const base = slot.mechanics;
  const pat = PATTERN_MECHANICS_MODIFIERS[patternKind] || PATTERN_MECHANICS_MODIFIERS.solid;
  return {
    materialId: slot.id,
    patternKind: patternKind || 'solid',
    warpScale: base.complianceScale * pat.warpScale,
    weftScale: base.complianceScale * pat.weftScale,
    shearScale: base.complianceScale * pat.shearScale,
    bendScale: base.complianceScale,
    maxPullScale: Math.max(0.35, Math.min(1.45, base.maxPullScale * pat.maxPullScale)),
    toughnessScale: Math.max(0.65, Math.min(2.4, base.toughnessScale * pat.toughnessScale)),
    reboundScale: base.reboundScale,
    audioKind: base.audioKind,
  };
}

// 内置程序化 Material ID 分区贴图预设
export const MATERIAL_ID_MAP_PRESETS = Object.freeze({
  none: { label: '单一材质（无分区贴图）' },
  'plush-cuff-sheer': { label: '分区样例：毛绒袜口 + 20D薄丝袜身' },
  'cuff-toe-reinforced': { label: '分区样例：加厚袜口 + 20D薄身 + 加固脚尖' },
  'lace-latex-mix': { label: '分区样例：丝绸花边 + 20D薄身 + 乳胶饰带' },
});

// 多 Pass 顶点外扩毛绒（Shell Fur）长度预设：适配短绒（珊瑚绒/天鹅绒）到长绒（羊羔绒/长毛绒）
export const MAX_FUR_SHELL_LAYERS = 32;
export const FUR_LENGTH_PRESETS = Object.freeze({
  short: Object.freeze({
    key: 'short',
    label: '短绒（珊瑚绒 · 16层）',
    layers: 16,
    lengthRatio: 0.012,
    density: 165,
    thickness: 0.92,
    gravity: 0.14,
  }),
  medium: Object.freeze({
    key: 'medium',
    label: '中绒（羊羔绒 · 24层）',
    layers: 24,
    lengthRatio: 0.024,
    density: 125,
    thickness: 0.84,
    gravity: 0.34,
  }),
  long: Object.freeze({
    key: 'long',
    label: '长绒（长毛绒 · 32层）',
    layers: 32,
    lengthRatio: 0.042,
    density: 95,
    thickness: 0.76,
    gravity: 0.62,
  }),
});

/**
 * 规范化多 Pass 毛绒外扩参数（短/中/长绒自适应层数、外扩距离、密度与重力垂坠）
 * @param {object} [options]
 * @returns {{ presetKey: string, layers: number, furLength: number, density: number, thickness: number, gravity: number }}
 */
export function resolveFurShellParams(options = {}) {
  const presetKey = FUR_LENGTH_PRESETS[options.preset] ? options.preset : 'short';
  const preset = FUR_LENGTH_PRESETS[presetKey];
  const modelHeight = Math.max(0.5, Number(options.modelHeight) || 16.5);
  const lengthScale = Math.max(0.10, Math.min(2.2, Number(options.lengthScale) || 1.0));
  const densityScale = Math.max(0.5, Math.min(1.8, Number(options.densityScale) || 1.0));
  return {
    presetKey,
    layers: Math.max(4, Math.min(MAX_FUR_SHELL_LAYERS, preset.layers)),
    furLength: preset.lengthRatio * modelHeight * lengthScale,
    density: preset.density * densityScale,
    thickness: preset.thickness,
    gravity: Math.max(0, Math.min(1.2, options.gravity ?? preset.gravity)),
  };
}

/**
 * 将材质 ID 贴图 R 通道字节（0..255）解码为材质槽索引（0..7）
 * 兼容两种制图方式：
 *   1) 精确小整数（0..7 直接对应 ID 0..7）；
 *   2) 灰度分段（8..255 按 8 档等分映射到 0..7，如 32/64/96/...）。
 * @param {number} rByte 0..255 整数
 * @returns {number} 0..7
 */
export function decodeMaterialIdChannel(rByte) {
  const v = Math.max(0, Math.min(255, Math.round(Number(rByte) || 0)));
  if (v <= 7) return v;
  return Math.min(7, Math.floor((v / 256) * 8));
}

/**
 * 纯函数计算织物有效光学覆盖率（alpha），供单元测试与着色器数值对齐校验
 * 不透明度优先级：100% 锁定 > 丹数基准 × 掠射 Fresnel 加深 × 拉伸变透 × 离肤调节 × 局部织纹
 * @param {object} params { denier, opaqueLock, stretchSense, airGapSense }
 * @param {object} state { ndotv, stretch, airGap, localDenierMul, localWeaveMask }
 * @returns {number} 0..1
 */
export function computeEffectiveCoverage(params, state = {}) {
  const localWeave = Math.max(0, Math.min(1, state.localWeaveMask ?? 1.0));
  if (localWeave <= 1e-4) return 0;
  if (params.opaqueLock) return 1.0;

  const denier = Math.max(8, Math.min(100, (params.denier ?? 20) * (state.localDenierMul ?? 1.0)));
  if (denier >= 99.5 && localWeave >= 0.995) return 1.0;

  // 丹数非线性映射到基础法向覆盖率：8D ≈ 0.22，20D ≈ 0.42，64D ≈ 0.78，100D ≈ 0.98
  const den01 = (denier - 8) / 92;
  const baseCov = 0.22 + 0.76 * Math.pow(den01, 0.72);

  // 掠射角（NdotV 趋近 0）时视线斜穿织线光学路径变长，边缘轮廓自然加深
  const ndotv = Math.max(0.02, Math.min(1.0, state.ndotv ?? 1.0));
  const grazingBoost = Math.pow(1.0 - ndotv, 1.85);
  const effectiveDen = baseCov + (1.0 - baseCov) * grazingBoost * (0.72 - 0.35 * den01);

  // 面内拉伸导致织线孔隙张开（拉伸变透）
  const stretch = Math.max(1.0, state.stretch ?? 1.0);
  const stretchSense = Math.max(0, Math.min(2.0, params.stretchSense ?? 1.0));
  const stretchFactor = 1.0 / (1.0 + Math.max(0, stretch - 1.0) * 1.65 * stretchSense);

  // 离肤间隙变化（正值使拉起离开皮肤的袜面显厚/略增不透明）
  const airGap = Math.max(0, state.airGap ?? 0);
  const airGapSense = Math.max(-1.0, Math.min(1.0, params.airGapSense ?? 0.55));
  const gapFactor = Math.max(0.4, Math.min(1.35, 1.0 + Math.min(airGap * 12.0, 0.45) * airGapSense));

  return Math.max(0.05, Math.min(1.0, effectiveDen * stretchFactor * gapFactor * localWeave));
}

/**
 * 将十六进制颜色字符串（如 '#18161f'）转为线性 RGB 数组
 */
export function hexToLinearRgb(hex) {
  const clean = String(hex || '#18161f').replace(/^#/u, '');
  const num = Number.parseInt(clean.length === 3
    ? clean.split('').map((c) => c + c).join('')
    : clean.padEnd(6, '0').slice(0, 6), 16);
  const srgb = [((num >> 16) & 255) / 255, ((num >> 8) & 255) / 255, (num & 255) / 255];
  return srgb.map((c) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)));
}

/**
 * 生成内置程序化 Material ID 分区贴图（DataTexture，NearestFilter，线性数据）
 * 通道约定：R = 材质 ID (0..7)，G = 局部丹数倍率 (128 = 1.0x)，B = 局部织纹覆盖 (255 = 1.0)
 * @param {object} THREE
 * @param {string} presetKey 'cuff-toe-reinforced' | 'lace-latex-mix'
 * @returns {object|null} THREE.DataTexture
 */
export function createBuiltinMaterialIdTexture(THREE, presetKey) {
  if (!presetKey || presetKey === 'none') return null;
  const width = 128;
  const height = 256;
  const data = new Uint8Array(width * height * 4);

  for (let y = 0; y < height; y++) {
    const v = y / (height - 1); // 0=脚踝/脚底，1=袜口顶部
    for (let x = 0; x < width; x++) {
      const u = x / (width - 1);
      const o = (y * width + x) * 4;
      let matId = 0; // 默认 20D 黑丝
      let denMul = 128; // 1.0x
      let weaveMask = 255;

      if (presetKey === 'plush-cuff-sheer') {
        if (v >= 0.78) {
          // 顶部蓬松毛绒袜口（ID 5=毛绒，自动触发多 Pass 顶点外扩）
          matId = 5;
          denMul = 255;
        } else if (v <= 0.12) {
          // 脚尖加固（ID 0 黑丝高丹数）
          matId = 0;
          denMul = 225;
        } else {
          matId = 0;
          denMul = 128;
        }
      } else if (presetKey === 'cuff-toe-reinforced') {
        if (v >= 0.87) {
          // 顶部加厚棉质防滑袜口（ID 3=棉布）
          matId = 3;
          denMul = 220;
        } else if (v <= 0.14) {
          // 脚踝/脚尖加固区（ID 0 黑丝 + 高丹数倍率）
          matId = 0;
          denMul = 235;
        } else {
          // 中段 20D 薄丝袜 + 隐约后背竖线装饰
          const backSeam = Math.abs(u - 0.5) < 0.015;
          matId = backSeam ? 2 : 0;
          denMul = backSeam ? 210 : 128;
        }
      } else if (presetKey === 'lace-latex-mix') {
        if (v >= 0.86) {
          // 顶部丝绸蕾丝花边（ID 2=丝绸 + 波浪镂空）
          matId = 2;
          denMul = 165;
          const wave = 0.5 + 0.5 * Math.sin(u * Math.PI * 24) * Math.sin((v - 0.86) * Math.PI * 18);
          weaveMask = wave > 0.3 ? 245 : 115;
        } else if (v >= 0.82 && v < 0.86) {
          // 袜口下方一圈高光乳胶饰带（ID 7=乳胶）
          matId = 7;
          denMul = 255;
        } else {
          matId = 0;
          denMul = 128;
        }
      }

      data[o] = matId;
      data[o + 1] = denMul;
      data[o + 2] = weaveMask;
      data[o + 3] = 255;
    }
  }

  const texture = new THREE.DataTexture(data, width, height, THREE.RGBAFormat);
  texture.magFilter = THREE.NearestFilter;
  texture.minFilter = THREE.NearestFilter;
  texture.generateMipmaps = false;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  if ('colorSpace' in texture && THREE.NoColorSpace) {
    texture.colorSpace = THREE.NoColorSpace;
  }
  texture.needsUpdate = true;
  return texture;
}

const VERTEX_SHADER = /* glsl */ `
  #include <common>
  #include <shadowmap_pars_vertex>

  attribute float aStretch;
  attribute float aAirGap;
  attribute float aPressure;

  varying vec2 vUv;
  varying vec3 vWorldNormal;
  varying vec3 vWorldPos;
  varying float vStretch;
  varying float vAirGap;
  varying float vPressure;

  void main() {
    vUv = uv;
    vStretch = max(1.0, aStretch);
    vAirGap = max(0.0, aAirGap);
    vPressure = clamp(aPressure, 0.0, 1.0);
    vec4 worldPosition = modelMatrix * vec4(position, 1.0);
    vec3 transformedNormal = normalMatrix * normal;
    vWorldPos = worldPosition.xyz;
    vWorldNormal = normalize(mat3(modelMatrix) * normal);
    #include <shadowmap_vertex>
    gl_Position = projectionMatrix * viewMatrix * worldPosition;
  }
`;

const FRAGMENT_SHADER = /* glsl */ `
  #include <common>
  #include <packing>
  #include <shadowmap_pars_fragment>

  uniform int uActiveMaterialId;
  uniform float uUseMaterialIdMap;
  uniform sampler2D uMaterialIdMap;
  uniform vec4 uPaletteColorDenier[8];
  uniform vec4 uPaletteOptics[8];
  uniform vec4 uPaletteAnisoFlags[8];

  // 全局面板覆写参数（仅在对应标志开启或单材质模式下覆写）
  uniform float uUseColorOverride;
  uniform vec3 uColorOverride;
  uniform float uUseDenierOverride;
  uniform float uDenierOverride;
  uniform float uUseMatteOverride;
  uniform float uMatteOverride;
  uniform float uStretchSenseOverride;
  uniform float uAirGapSenseOverride;
  uniform float uGlobalOpaqueLock;
  uniform float uShadowStrength;
  uniform float uCuffIndentVisual;
  uniform float uGlossBoost;
  uniform float uUsePatternMap;
  uniform float uPatternCutout;
  uniform vec2 uPatternRepeat;
  uniform sampler2D uPatternMap;
  uniform float uUseDamageMap;
  uniform sampler2D uDamageMap;
  uniform float uUseLiquidMap;
  uniform sampler2D uLiquidMap;

  // 同步自 mmd-ar-test 场景的主光、补光与环境光
  uniform vec3 uKeyLightDir;
  uniform vec3 uKeyLightColor;
  uniform vec3 uFillLightDir;
  uniform vec3 uFillLightColor;
  uniform vec3 uAmbientColor;
  uniform vec3 pmxRimColor1;
  uniform vec3 pmxRimColor2;
  uniform float pmxRimIntensity1;
  uniform float pmxRimIntensity2;
  uniform vec3 pmxRimDirection1;
  uniform vec3 pmxRimDirection2;
  uniform float uCuffV;
  uniform float uRolled;

  varying vec2 vUv;
  varying vec3 vWorldNormal;
  varying vec3 vWorldPos;
  varying float vStretch;
  varying float vAirGap;
  varying float vPressure;

  // 兼容 WebGL1/2 的无动态索引查表（8 槽常数展开，移动端零分支驱动风险）
  void lookupPalette(float id, out vec4 cd, out vec4 opt, out vec4 af) {
    cd = vec4(0.0);
    opt = vec4(0.0);
    af = vec4(0.0);
    for (int i = 0; i < 8; i++) {
      float w = 1.0 - step(0.5, abs(id - float(i)));
      cd += uPaletteColorDenier[i] * w;
      opt += uPaletteOptics[i] * w;
      af += uPaletteAnisoFlags[i] * w;
    }
  }

  // 兼容 0..7 精确字节和 0..255 八档灰度的 ID 解码
  float decodeMatId(float rNorm) {
    float rByte = floor(rNorm * 255.0 + 0.5);
    if (rByte <= 7.5) return clamp(rByte, 0.0, 7.0);
    return clamp(floor((rByte / 256.0) * 8.0), 0.0, 7.0);
  }

  // Charlie 微纤维分布（丝袜/丝绸/毛绒边缘柔光）
  float dCharlie(float roughness, float ndoth) {
    float invR = 1.0 / max(roughness, 0.08);
    float sin2h = max(1.0 - ndoth * ndoth, 0.0078125);
    return (2.0 + invR) * pow(sin2h, invR * 0.5) / (2.0 * PI);
  }

  // 各向异性 GGX 法线分布（沿经纬织线拉长高光带）
  float dAnisoGGX(float ndoth, float tdoth, float bdoth, float ax, float ay) {
    float a2 = ax * ay;
    vec3 v = vec3(ay * tdoth, ax * bdoth, a2 * ndoth);
    float v2 = dot(v, v);
    float w2 = a2 / max(v2, 1e-5);
    return a2 * w2 * w2 / PI;
  }

  // Schlick Fresnel（基于纤维折射率 IOR）
  float fresnelSchlick(float cosTheta, float ior) {
    float r0 = (ior - 1.0) / (ior + 1.0);
    float f0 = r0 * r0;
    return f0 + (1.0 - f0) * pow(clamp(1.0 - cosTheta, 0.0, 1.0), 5.0);
  }

  vec3 evalLight(
    vec3 L, vec3 lightCol, vec3 N, vec3 T, vec3 B, vec3 V,
    vec3 baseCol, float rough, float matte, float sheen, float ior, float dirAniso, float glossBoost
  ) {
    float ndotl = max(dot(N, L), 0.0);
    if (ndotl <= 0.0) return vec3(0.0);
    float ndotv = max(dot(N, V), 0.02);
    vec3 H = normalize(L + V);
    float ndoth = max(dot(N, H), 0.0);
    float vdoth = max(dot(V, H), 0.0);

    // 经纬各向异性粗糙度（油亮光泽 glossBoost > 1 时自动收紧高光带并提升镜面强度）
    float effRough = mix(rough, max(0.14, rough * 0.52), clamp((glossBoost - 1.0) * 0.85, 0.0, 1.0));
    float aspect = mix(1.0, 0.36, dirAniso);
    float ax = max(0.05, effRough * effRough * aspect);
    float ay = max(0.05, effRough * effRough / aspect);
    float D = dAnisoGGX(ndoth, dot(T, H), dot(B, H), ax, ay);
    float F = fresnelSchlick(vdoth, ior);
    float vis = 0.25 / max(ndotl * ndotv + 0.15, 0.15);
    float specScale = (1.0 - matte * 0.92) * glossBoost;
    vec3 spec = vec3(D * F * vis * specScale);

    // Charlie 微纤维绒毛散射（掠射轮廓柔和光带）
    float sheenTerm = dCharlie(max(effRough, 0.22), ndoth) * sheen * (0.28 + 0.72 * pow(1.0 - ndotv, 2.0)) * (1.0 - matte * 0.45);
    vec3 sheenCol = mix(baseCol + vec3(0.18), vec3(1.0), 0.35) * sheenTerm * 0.28;

    vec3 diff = baseCol / PI;
    return (diff + spec + sheenCol) * lightCol * ndotl;
  }

  // 细小水珠闪烁采样（用于水湿丝袜表面微粒反光）
  float waterBeads(vec2 uv) {
    vec2 cell = floor(uv);
    vec2 f = fract(uv) - 0.5;
    float h = fract(sin(dot(cell, vec2(127.1, 311.7))) * 43758.5453);
    vec2 off = vec2(fract(h * 13.7), fract(h * 29.3)) - 0.5;
    float d = length(f - off * 0.55);
    return smoothstep(0.16, 0.03, d) * step(0.62, h);
  }

  void main() {
    vec3 N = normalize(vWorldNormal);
    if (!gl_FrontFacing) N = -N;
    vec3 V = normalize(cameraPosition - vWorldPos);
    float ndotv = clamp(dot(N, V), 0.02, 1.0);

    // 构造稳定经纬切线基（经向沿世界 Y 腿长，纬向沿腿围）
    vec3 upAxis = abs(N.y) < 0.95 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
    vec3 T = normalize(cross(upAxis, N)); // 纬向切线
    vec3 B = normalize(cross(N, T));      // 经向副切线

    // 1. 材质 ID 查表（支持贴图逐像素切换 0..7 槽）
    float matId = float(uActiveMaterialId);
    float localDenMul = 1.0;
    float localWeaveMask = 1.0;
    if (uUseMaterialIdMap > 0.5) {
      vec4 idSample = texture2D(uMaterialIdMap, vUv);
      matId = decodeMatId(idSample.r);
      localDenMul = mix(0.35, 2.0, idSample.g);
      localWeaveMask = idSample.b;
    }

    vec4 cd; vec4 opt; vec4 af;
    lookupPalette(matId, cd, opt, af);

    // 非分区模式或开启覆写时叠加用户面板参数
    vec3 baseCol = (uUseColorOverride > 0.5 && uUseMaterialIdMap < 0.5) ? uColorOverride : cd.rgb;
    float denier = ((uUseDenierOverride > 0.5 && uUseMaterialIdMap < 0.5) ? uDenierOverride : cd.a) * localDenMul;
    denier = clamp(denier, 8.0, 100.0);
    float rough = opt.r;
    float matte = (uUseMatteOverride > 0.5) ? uMatteOverride : opt.g;
    float sheen = opt.b;
    float ior = opt.a;
    float dirAniso = af.r;
    float stretchSense = af.g * uStretchSenseOverride;
    float airGapSense = af.b * uAirGapSenseOverride;
    float opaqueLock = max(af.a, uGlobalOpaqueLock);

    // 2. 程序化细织纹 + fwidth 远景抗闪烁过滤
    vec2 weaveFreq = vec2(190.0, 260.0);
    vec2 weaveCoord = vUv * weaveFreq;
    float filterAmt = clamp(length(fwidth(weaveCoord)) * 0.45, 0.0, 1.0);
    float microWeave = 0.5 + 0.25 * sin(weaveCoord.x * 6.28318) + 0.25 * sin(weaveCoord.y * 6.28318);
    float weaveMod = mix(0.92 + 0.14 * microWeave, 1.0, filterAmt);
    baseCol *= mix(1.0, weaveMod, 0.65);

    // 2.2 采样原 siwa 丝袜花纹贴图（渔网/蕾丝网眼镂空、植绒波点、显瘦竖条纹）
    float patternWeight = 1.0;
    if (uUsePatternMap > 0.5) {
      float pat = texture2D(uPatternMap, vUv * uPatternRepeat).r;
      if (uPatternCutout > 0.5) {
        if (pat < 0.14) discard;
        patternWeight = smoothstep(0.14, 0.55, pat);
        denier = clamp(denier * mix(0.6, 1.35, patternWeight), 8.0, 100.0);
      } else {
        // 波点/竖条纹：在薄丝基底上叠加加厚植绒花纹
        denier = clamp(denier * mix(0.75, 2.15, pat), 8.0, 100.0);
        baseCol *= mix(1.0, 0.86, pat * 0.4);
      }
      localWeaveMask *= patternWeight;
    }

    // 2.5 采样原 siwa 三通道丝袜破损掩膜（R=残存纱线、G=结构破口、B=边缘聚拢断丝加厚；255=完好）
    float snagAmt = 0.0;
    float tearRim = 0.0;
    if (uUseDamageMap > 0.5) {
      vec4 dmg = texture2D(uDamageMap, vUv);
      float surviving = dmg.r;
      float opening = 1.0 - dmg.g;
      float gathered = 1.0 - dmg.b;
      // 破洞内部且无残存断丝的真实镂空区直接 discard；残存悬垂断丝与脱针阶梯保留 3D 光照
      if (surviving < 0.08 && opening > 0.72) {
        discard;
      }
      snagAmt = clamp((1.0 - surviving) * (1.0 - opening * 0.5), 0.0, 1.0);
      tearRim = gathered;
      denier = clamp(denier * mix(0.28, 1.0, surviving) + tearRim * 26.0, 8.0, 100.0);
      baseCol *= mix(1.0, 0.78, tearRim * 0.65);
      // 破洞中残存的细丝按 R 通道直接缩放织纹覆盖率
      localWeaveMask *= mix(1.0, surviving, opening * 0.85);
    }

    // 袜口勒紧收边微加厚与勒痕柔暗
    float cuffTight = vPressure * uCuffIndentVisual;
    denier = clamp(denier + cuffTight * 18.0, 8.0, 100.0);

    // 3. 计算有效光学覆盖率（不透明度优先级严格对齐 computeEffectiveCoverage）
    float alpha = 1.0;
    if (localWeaveMask <= 0.001) {
      discard;
    }
    if (opaqueLock < 0.5 && !(denier >= 99.5 && localWeaveMask >= 0.995 && snagAmt < 0.05)) {
      float den01 = clamp((denier - 8.0) / 92.0, 0.0, 1.0);
      float baseCov = 0.22 + 0.76 * pow(den01, 0.72);
      float grazing = pow(1.0 - ndotv, 1.85);
      float effDen = baseCov + (1.0 - baseCov) * grazing * (0.72 - 0.35 * den01);
      float stretchFactor = 1.0 / (1.0 + max(0.0, vStretch - 1.0) * 1.65 * stretchSense);
      float gapFactor = clamp(1.0 + min(vAirGap * 12.0, 0.45) * airGapSense, 0.4, 1.35);
      float snagFactor = mix(1.0, 0.42, snagAmt);
      alpha = clamp(effDen * stretchFactor * gapFactor * localWeaveMask * snagFactor + tearRim * 0.25, 0.05, 1.0);
    }

    // 4. 采样 Three.js 原生主/补光软阴影并应用 uShadowStrength（0..1.5）
    float keyShadow = 1.0;
    float fillShadow = 1.0;
    #if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 0
      keyShadow = getShadow(
        directionalShadowMap[ 0 ],
        directionalLightShadows[ 0 ].shadowMapSize,
        directionalLightShadows[ 0 ].shadowBias,
        directionalLightShadows[ 0 ].shadowRadius,
        vDirectionalShadowCoord[ 0 ]
      );
      #if NUM_DIR_LIGHT_SHADOWS > 1
        fillShadow = getShadow(
          directionalShadowMap[ 1 ],
          directionalLightShadows[ 1 ].shadowMapSize,
          directionalLightShadows[ 1 ].shadowBias,
          directionalLightShadows[ 1 ].shadowRadius,
          vDirectionalShadowCoord[ 1 ]
        );
      #endif
    #endif
    float shdDirect = clamp(uShadowStrength, 0.0, 1.0);
    float effKeyShd = mix(1.0, keyShadow, shdDirect);
    float effFillShd = mix(1.0, fillShadow, shdDirect);
    // 阴影强度 > 1.0 时适度压暗阴影区环境光，实现更深邃的投影对比度
    float shdAmbientMul = mix(1.0, 0.50, clamp(uShadowStrength - 1.0, 0.0, 0.5) * 2.0 * (1.0 - keyShadow));

    // 4.5 条纹 / 花纹 / 袜口罗口滚边 / 卷边横褶实时法线扰动（在主光、补光与双边缘光之前生效）
    float stretchDelta = clamp(vStretch - 1.0, 0.0, 0.85);
    {
      float tauB = 6.283185307;
      float dHdU = 0.0;
      float dHdV = 0.0;
      if (uUsePatternMap > 0.5) {
        vec2 pUv = vUv * uPatternRepeat;
        vec2 duv = vec2(1.0 / 256.0);
        float pL = texture2D(uPatternMap, pUv - vec2(duv.x, 0.0)).r;
        float pR = texture2D(uPatternMap, pUv + vec2(duv.x, 0.0)).r;
        float pD = texture2D(uPatternMap, pUv - vec2(0.0, duv.y)).r;
        float pU = texture2D(uPatternMap, pUv + vec2(0.0, duv.y)).r;
        float pC = texture2D(uPatternMap, pUv).r;
        // 镂空网眼/蕾丝与竖条纹分别按立体织线浮雕强度扰动切向法线；拉扯绷紧时浮雕略微拉平，缝隙进一步撑透
        float stretchFlatten = mix(1.0, 0.45, clamp(stretchDelta * 1.6, 0.0, 1.0));
        float patBump = mix(0.32, 0.55, uPatternCutout) * stretchFlatten;
        dHdU += (pR - pL) * patBump;
        dHdV += (pU - pD) * patBump;
        if (opaqueLock < 0.5 && stretchDelta > 0.01) {
          float gapOpen = (1.0 - pC) * clamp(stretchDelta * 1.25, 0.0, 0.65);
          alpha = max(0.04, alpha * (1.0 - gapOpen * 0.55));
        }
      }
      float rolledB = clamp(uRolled, 0.0, 1.0);
      float cuffDistB = (uCuffV - vUv.y) * 3.92;
      float absDistB = abs(cuffDistB);
      if (cuffDistB >= -0.02) {
        float rimWidthB = 1.0 - 0.62 * rolledB;
        float trimB = (1.0 - smoothstep(0.114 * rimWidthB, 0.122 * rimWidthB, cuffDistB))
                    * (1.0 - smoothstep(0.03, 0.42, rolledB));
        float p1d = ((cuffDistB - 0.012) / (0.006 * 0.006)) * exp(-pow((cuffDistB - 0.012) / 0.006, 2.0));
        float p2d = ((cuffDistB - 0.102) / (0.005 * 0.005)) * exp(-pow((cuffDistB - 0.102) / 0.005, 2.0));
        dHdV += clamp((p1d + p2d) * 0.0018, -0.45, 0.45) * trimB;
        dHdU += (-sin(tauB * vUv.x * 150.0)) * 0.14 * trimB;
      }
      if (rolledB > 0.005) {
        float onRollRingB = step(uCuffV, vUv.y);
        float bunchB = max(onRollRingB * clamp(rolledB * 2.2, 0.35, 1.0), rolledB * exp(-max(0.0, cuffDistB) * 22.0));
        float foldPhaseB = 17.0 * absDistB + 0.18 * sin(tauB * vUv.x * 4.0 + absDistB * 21.0);
        float dFold = -sin(tauB * foldPhaseB);
        dHdV += dFold * 0.36 * bunchB;
      }
      if (abs(dHdU) + abs(dHdV) > 1e-4) {
        N = normalize(N - T * dHdU - B * dHdV);
        T = normalize(T - N * dot(N, T));
        B = normalize(cross(N, T));
        ndotv = clamp(dot(N, V), 0.02, 1.0);
      }
    }

    // 5. 透视线性 PBR 光照（主光×阴影 + 补光×阴影 + 环境光 + 灯光面板两盏边缘光 + 离肤/袜口微阴影）
    // 皮革/乳胶受拉绷紧时镜面高光微微收紧提亮
    float effGloss = uGlossBoost * (1.0 + stretchDelta * 0.65 * step(5.5, matId));
    vec3 lit = baseCol * uAmbientColor * 0.58 * shdAmbientMul;
    lit += evalLight(uKeyLightDir, uKeyLightColor, N, T, B, V, baseCol, rough, matte, sheen, ior, dirAniso, effGloss) * effKeyShd;
    lit += evalLight(uFillLightDir, uFillLightColor, N, T, B, V, baseCol, rough, matte, sheen, ior, dirAniso, effGloss) * effFillShd;
    // 对齐 PMX display-pmx-lighting-mode.mjs 的两盏边缘光（使用扰动后的条纹/褶皱法线 N）
    {
      float pmxRimEdge = smoothstep(0.35, 0.8, 1.0 - ndotv);
      vec3 rDir1 = normalize(pmxRimDirection1);
      vec3 rDir2 = normalize(pmxRimDirection2);
      lit += pmxRimEdge * (
        pmxRimColor1 * pmxRimIntensity1 * max(dot(N, rDir1), 0.0) +
        pmxRimColor2 * pmxRimIntensity2 * max(dot(N, rDir2), 0.0)
      );
    }
    // 离肤间隙与袜口勒紧处轻微变暗增强立体层次
    lit *= mix(1.0, 0.88, clamp(vAirGap * 14.0, 0.0, 1.0));
    lit *= mix(1.0, 0.84, clamp(cuffTight, 0.0, 1.0));

    // 5.5 原 siwa 袜口罗口横条（未卷起双道滚边与细罗纹）+ 卷边横褶条纹（卷起后高频横向褶皱与堆叠增厚）
    {
      float tau = 6.283185307;
      float rolled = clamp(uRolled, 0.0, 1.0);
      float cuffDist = (uCuffV - vUv.y) * 3.92;
      float absDist = abs(cuffDist);
      if (cuffDist >= -0.02) {
        float rimWidth = 1.0 - 0.62 * rolled;
        float trim = (1.0 - smoothstep(0.114 * rimWidth, 0.122 * rimWidth, cuffDist))
                   * (1.0 - smoothstep(0.03, 0.42, rolled));
        float b1 = exp(-pow((cuffDist - 0.021) / 0.026, 2.0));
        float b2 = exp(-pow((cuffDist - 0.092) / 0.015, 2.0));
        float binding = b1 + 0.45 * b2;
        float p1 = exp(-pow((cuffDist - 0.012) / 0.006, 2.0));
        float p2 = exp(-pow((cuffDist - 0.102) / 0.005, 2.0));
        float piping = p1 + p2;
        float fineRib = 0.5 + 0.5 * cos(tau * vUv.x * 150.0);
        float softLit = clamp(dot(N, uKeyLightDir) * 0.5 + 0.5, 0.0, 1.0);

        lit *= (1.0 - 0.12 * trim + 0.115 * binding);
        lit += vec3(0.04, 0.037, 0.039) * sheen * binding * softLit;
        lit = lit * (1.0 - 0.08 * trim) + uKeyLightColor * effKeyShd * (0.024 * piping + 0.008 * trim * fineRib);
        if (opaqueLock < 0.5) {
          alpha = mix(alpha, max(alpha, 0.76 + 0.14 * piping), trim);
        }
      }

      // 卷起后的高频横向卷褶条纹（覆盖卷边圆环自身 vUv.y >= uCuffV 以及紧邻袜口下方的堆积带）
      if (rolled > 0.005) {
        float onRollRing = step(uCuffV, vUv.y);
        float bunch = max(onRollRing * clamp(rolled * 2.2, 0.35, 1.0), rolled * exp(-max(0.0, cuffDist) * 22.0));
        float foldPhase = 17.0 * absDist + 0.18 * sin(tau * vUv.x * 4.0 + absDist * 21.0);
        float rollFold = 0.5 + 0.5 * cos(tau * foldPhase);
        lit *= (1.0 + bunch * (0.28 * rollFold - 0.13));
        if (opaqueLock < 0.5) {
          alpha = mix(alpha, max(alpha, 0.85), bunch * 0.72);
        }
      }
    }

    // 6. 原 siwa 四通道表面液体光学合成（吸水变深增透 + 水膜高光水珠 + 绵密泡沫 + 高光黏液）
    if (uUseLiquidMap > 0.5) {
      vec4 wetField = texture2D(uLiquidMap, vUv);
      float soaked = clamp(wetField.r * 1.45, 0.0, 1.0);
      float pool = clamp(wetField.g * 1.55, 0.0, 1.0);
      float foam = clamp(wetField.b * 2.0 - 1.0, 0.0, 1.0);
      float gel = clamp(1.0 - wetField.b * 2.0, 0.0, 1.0);

      // 纤维吸水：底色变深且薄丝更贴肤透肉
      lit *= (1.0 - 0.56 * soaked);
      if (opaqueLock < 0.5) {
        alpha = mix(alpha, alpha * 0.76, soaked);
      }

      // 表面水膜与黏液高光泽镜面反射 + 细小水珠闪烁
      if (pool + gel > 0.005) {
        vec3 Hw = normalize(uKeyLightDir + V);
        float ndothW = max(dot(N, Hw), 0.0);
        float waterSpec = dAnisoGGX(ndothW, dot(T, Hw), dot(B, Hw), 0.055, 0.055) * 0.14;
        float filmF = fresnelSchlick(ndotv, 1.333);
        vec3 filmCol = uKeyLightColor * waterSpec * effKeyShd + uAmbientColor * filmF * 0.55;
        lit = lit * (1.0 - pool * filmF * 0.65) + (pool + gel * 0.85) * filmCol;
        float specks = waterBeads(vUv * vec2(42.0, 96.0));
        lit += vec3(0.75, 0.88, 1.0) * specks * clamp(pool + soaked * 0.55, 0.0, 1.0) * effKeyShd * 0.45;
        alpha = max(alpha, pool * 0.28);
      }

      // 绵密沐浴泡沫（高频微气泡边缘高光）
      if (foam > 0.01) {
        vec2 fCell = vUv * vec2(83.0, 173.0);
        fCell += 0.17 * sin(fCell.yx * 1.32);
        float bubble = length(fract(fCell) - 0.5);
        float foamRim = 1.0 - smoothstep(0.018, 0.082, abs(bubble - 0.34));
        vec3 foamCol = (vec3(0.84, 0.90, 0.96) + foamRim * 0.16) * (uAmbientColor * 0.55 + uKeyLightColor * 0.55 * effKeyShd);
        lit = mix(lit, foamCol, foam * (0.68 + 0.32 * foamRim));
        alpha = max(alpha, foam * 0.95);
      }

      // 半透明高光泽黏液
      if (gel > 0.01) {
        vec3 gelCol = vec3(0.76, 0.92, 0.90) * (uAmbientColor * 0.45 + uKeyLightColor * 0.65 * effKeyShd) + vec3(0.22) * pow(gel, 4.0);
        lit = mix(lit, gelCol, gel * 0.72);
        alpha = max(alpha, gel * 0.82);
      }
    }

    gl_FragColor = vec4(lit, alpha);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

/**
 * 创建内置 8 槽材质表与 Material ID 贴图查表的透视 PBR ShaderMaterial
 * @param {object} THREE
 * @param {object} [options]
 * @returns {object} THREE.ShaderMaterial
 */
export function createFabricPbrMaterial(THREE, options = {}) {
  const paletteColorDenier = FABRIC_MATERIAL_PALETTE.map(
    (p) => new THREE.Vector4(p.color[0], p.color[1], p.color[2], p.denier)
  );
  const paletteOptics = FABRIC_MATERIAL_PALETTE.map(
    (p) => new THREE.Vector4(p.roughness, p.matte, p.sheen, p.ior)
  );
  const paletteAnisoFlags = FABRIC_MATERIAL_PALETTE.map(
    (p) => new THREE.Vector4(p.direction, p.stretchSense, p.airGapSense, p.opaqueLock ? 1.0 : 0.0)
  );

  // 1x1 占位贴图（未启用 Material ID / Damage 贴图时保证采样器合法）
  const fallbackMap = new THREE.DataTexture(new Uint8Array([0, 128, 255, 255]), 1, 1, THREE.RGBAFormat);
  fallbackMap.magFilter = THREE.NearestFilter;
  fallbackMap.minFilter = THREE.NearestFilter;
  fallbackMap.needsUpdate = true;

  const fallbackDamageMap = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1, THREE.RGBAFormat);
  fallbackDamageMap.magFilter = THREE.LinearFilter;
  fallbackDamageMap.minFilter = THREE.LinearFilter;
  fallbackDamageMap.needsUpdate = true;

  const fallbackPatternMap = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1, THREE.RGBAFormat);
  fallbackPatternMap.magFilter = THREE.LinearFilter;
  fallbackPatternMap.minFilter = THREE.LinearFilter;
  fallbackPatternMap.needsUpdate = true;

  const fallbackLiquidMap = new THREE.DataTexture(new Uint8Array([0, 0, 128, 255]), 1, 1, THREE.RGBAFormat);
  fallbackLiquidMap.magFilter = THREE.LinearFilter;
  fallbackLiquidMap.minFilter = THREE.LinearFilter;
  fallbackLiquidMap.needsUpdate = true;

  const activeId = Math.max(0, Math.min(7, options.materialId ?? 0));
  const preset = FABRIC_MATERIAL_PALETTE[activeId];

  const customUniforms = {
    uActiveMaterialId: { value: activeId },
    uUseMaterialIdMap: { value: 0.0 },
    uMaterialIdMap: { value: fallbackMap },
    uPaletteColorDenier: { value: paletteColorDenier },
    uPaletteOptics: { value: paletteOptics },
    uPaletteAnisoFlags: { value: paletteAnisoFlags },
    uUseColorOverride: { value: 0.0 },
    uColorOverride: { value: new THREE.Vector3(...preset.color) },
    uUseDenierOverride: { value: 0.0 },
    uDenierOverride: { value: preset.denier },
    uUseMatteOverride: { value: 0.0 },
    uMatteOverride: { value: preset.matte },
    uStretchSenseOverride: { value: 1.0 },
    uAirGapSenseOverride: { value: 1.0 },
    uGlobalOpaqueLock: { value: preset.opaqueLock ? 1.0 : 0.0 },
    uShadowStrength: { value: options.shadowStrength ?? 1.50 },
    uCuffIndentVisual: { value: options.cuffIndentVisual ?? 0.35 },
    uGlossBoost: { value: options.glossBoost ?? 1.0 },
    uUsePatternMap: { value: 0.0 },
    uPatternCutout: { value: 0.0 },
    uPatternRepeat: { value: new THREE.Vector2(1, 1) },
    uPatternMap: { value: fallbackPatternMap },
    uUseDamageMap: { value: 0.0 },
    uDamageMap: { value: fallbackDamageMap },
    uUseLiquidMap: { value: 0.0 },
    uLiquidMap: { value: fallbackLiquidMap },
    uKeyLightDir: { value: new THREE.Vector3(0.4, 0.8, 0.5).normalize() },
    uKeyLightColor: { value: new THREE.Vector3(1.15, 1.12, 1.08) },
    uFillLightDir: { value: new THREE.Vector3(-0.5, 0.35, 0.4).normalize() },
    uFillLightColor: { value: new THREE.Vector3(0.45, 0.48, 0.55) },
    uAmbientColor: { value: new THREE.Vector3(0.55, 0.55, 0.58) },
    pmxRimColor1: { value: new THREE.Color('#ffffff') },
    pmxRimColor2: { value: new THREE.Color('#ffffff') },
    pmxRimIntensity1: { value: 0.0 },
    pmxRimIntensity2: { value: 0.0 },
    pmxRimDirection1: { value: new THREE.Vector3(0, 0, -1) },
    pmxRimDirection2: { value: new THREE.Vector3(0, 0, -1) },
    uCuffV: { value: 1.0 },
    uRolled: { value: 0.0 },
  };
  const uniforms = THREE.UniformsUtils.merge([THREE.UniformsLib.lights, customUniforms]);

  const material = new THREE.ShaderMaterial({
    vertexShader: VERTEX_SHADER,
    fragmentShader: FRAGMENT_SHADER,
    lights: true,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
    extensions: { derivatives: true },
    uniforms,
  });

  material.userData.mdClothFallbackMap = fallbackMap;
  material.userData.mdClothCustomMap = null;

  /**
   * 切换或清除材质 ID 贴图（强制 NearestFilter 避免边界插值出错误 ID）
   */
  material.setMaterialIdTexture = (texture) => {
    if (material.userData.mdClothCustomMap && material.userData.mdClothCustomMap !== texture) {
      material.userData.mdClothCustomMap.dispose?.();
    }
    if (!texture) {
      material.userData.mdClothCustomMap = null;
      material.uniforms.uMaterialIdMap.value = fallbackMap;
      material.uniforms.uUseMaterialIdMap.value = 0.0;
      return;
    }
    texture.magFilter = THREE.NearestFilter;
    texture.minFilter = THREE.NearestFilter;
    texture.generateMipmaps = false;
    if ('colorSpace' in texture && THREE.NoColorSpace) {
      texture.colorSpace = THREE.NoColorSpace;
    }
    texture.needsUpdate = true;
    material.userData.mdClothCustomMap = texture;
    material.uniforms.uMaterialIdMap.value = texture;
    material.uniforms.uUseMaterialIdMap.value = 1.0;
  };

  /**
   * 绑定或解除丝袜花纹贴图（uPatternMap，如渔网/蕾丝/波点/竖条纹）
   */
  material.setPatternTexture = (texture, repeat = [1, 1], cutout = false) => {
    if (!texture) {
      material.uniforms.uPatternMap.value = fallbackPatternMap;
      material.uniforms.uUsePatternMap.value = 0.0;
      material.uniforms.uPatternCutout.value = 0.0;
      material.uniforms.uPatternRepeat.value.set(1, 1);
      return;
    }
    material.uniforms.uPatternMap.value = texture;
    material.uniforms.uUsePatternMap.value = 1.0;
    material.uniforms.uPatternCutout.value = cutout ? 1.0 : 0.0;
    material.uniforms.uPatternRepeat.value.set(repeat[0] ?? 1, repeat[1] ?? 1);
  };

  /**
   * 绑定或解除丝袜破损贴图（uDamageMap）
   */
  material.setDamageTexture = (texture) => {
    if (!texture) {
      material.uniforms.uDamageMap.value = fallbackDamageMap;
      material.uniforms.uUseDamageMap.value = 0.0;
      return;
    }
    material.uniforms.uDamageMap.value = texture;
    material.uniforms.uUseDamageMap.value = 1.0;
  };

  /**
   * 绑定或解除表面液体贴图（uLiquidMap）
   */
  material.setLiquidTexture = (texture) => {
    if (!texture) {
      material.uniforms.uLiquidMap.value = fallbackLiquidMap;
      material.uniforms.uUseLiquidMap.value = 0.0;
      return;
    }
    material.uniforms.uLiquidMap.value = texture;
    material.uniforms.uUseLiquidMap.value = 1.0;
  };

  const origDispose = material.dispose.bind(material);
  material.dispose = () => {
    material.userData.mdClothCustomMap?.dispose?.();
    fallbackMap.dispose();
    fallbackDamageMap.dispose();
    fallbackPatternMap.dispose();
    fallbackLiquidMap.dispose();
    origDispose();
  };

  return material;
}

/**
 * 追踪 mmd-ar-test 场景中的主光、补光与环境光并同步到 PBR 材质 uniform
 * @param {object} material createFabricPbrMaterial 实例
 * @param {object} scene Three.js Scene
 */
export function syncSceneLighting(material, scene) {
  if (!material?.uniforms || !scene?.traverse) return;
  const dirLights = [];
  let ambR = 0.25, ambG = 0.25, ambB = 0.28;
  let hasAmb = false;
  let rimSourceUniforms = null;

  scene.traverse((obj) => {
    if (!obj || obj.visible === false) return;
    if (obj.isDirectionalLight) {
      dirLights.push(obj);
    } else if (obj.isAmbientLight || obj.isHemisphereLight) {
      const inten = obj.intensity ?? 1;
      const c = obj.color;
      if (!hasAmb) { ambR = 0; ambG = 0; ambB = 0; hasAmb = true; }
      ambR += (c?.r ?? 1) * inten;
      ambG += (c?.g ?? 1) * inten;
      ambB += (c?.b ?? 1) * inten;
    } else if (!rimSourceUniforms && obj.isMesh && obj.material) {
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const m of mats) {
        if (m && m !== material && m.isMMDToonMaterial && m.uniforms?.pmxRimIntensity1) {
          rimSourceUniforms = m.uniforms;
          break;
        }
      }
    }
  });

  dirLights.sort((a, b) => (b.intensity ?? 0) - (a.intensity ?? 0));
  if (dirLights[0]) {
    const k = dirLights[0];
    const p = k.position;
    const len = Math.hypot(p.x, p.y, p.z) || 1;
    material.uniforms.uKeyLightDir.value.set(p.x / len, p.y / len, p.z / len);
    const inten = Math.max(0.2, k.intensity ?? 1);
    material.uniforms.uKeyLightColor.value.set(k.color.r * inten, k.color.g * inten, k.color.b * inten);
  }
  if (dirLights[1]) {
    const f = dirLights[1];
    const p = f.position;
    const len = Math.hypot(p.x, p.y, p.z) || 1;
    material.uniforms.uFillLightDir.value.set(p.x / len, p.y / len, p.z / len);
    const inten = Math.max(0.05, f.intensity ?? 0.4);
    material.uniforms.uFillLightColor.value.set(f.color.r * inten, f.color.g * inten, f.color.b * inten);
  }
  material.uniforms.uAmbientColor.value.set(
    Math.min(1.6, ambR),
    Math.min(1.6, ambG),
    Math.min(1.6, ambB)
  );
  // 同步宿主 PMX 材质上的两盏边缘光参数（颜色、强度、世界方向）
  if (rimSourceUniforms && material.uniforms.pmxRimIntensity1) {
    for (const idx of [1, 2]) {
      const srcCol = rimSourceUniforms[`pmxRimColor${idx}`]?.value;
      const srcInt = rimSourceUniforms[`pmxRimIntensity${idx}`]?.value;
      const srcDir = rimSourceUniforms[`pmxRimDirection${idx}`]?.value;
      if (srcCol && material.uniforms[`pmxRimColor${idx}`]?.value?.copy) {
        material.uniforms[`pmxRimColor${idx}`].value.copy(srcCol);
      }
      if (Number.isFinite(srcInt)) {
        material.uniforms[`pmxRimIntensity${idx}`].value = srcInt;
      }
      if (srcDir && material.uniforms[`pmxRimDirection${idx}`]?.value?.copy) {
        material.uniforms[`pmxRimDirection${idx}`].value.copy(srcDir);
      }
    }
  }
}

const FUR_SHELL_VERTEX_SHADER = /* glsl */ `
  #include <common>
  #include <shadowmap_pars_vertex>

  attribute float aStretch;

  uniform float uShellHeight;
  uniform float uFurLength;
  uniform float uFurGravity;

  varying vec2 vUv;
  varying vec3 vWorldNormal;
  varying vec3 vWorldPos;
  varying float vFurStretch;

  void main() {
    vUv = uv;
    vFurStretch = aStretch;
    // 沿局部外法线逐层外扩，受拉扯时毛绒略微倒伏压低，并在世界空间施加垂直重力垂坠
    float h = clamp(uShellHeight, 0.0, 1.0);
    float stretchFlatten = 1.0 - clamp(aStretch - 1.0, 0.0, 0.8) * 0.35;
    vec3 nLocal = normalize(normal);
    vec3 displaced = position + nLocal * (uFurLength * stretchFlatten * h);

    vec4 worldPosition = modelMatrix * vec4(displaced, 1.0);
    float worldScale = length(vec3(modelMatrix[1][0], modelMatrix[1][1], modelMatrix[1][2]));
    worldPosition.y -= uFurLength * max(worldScale, 0.001) * uFurGravity * (h * h);

    vec3 transformedNormal = normalMatrix * nLocal;
    vWorldPos = worldPosition.xyz;
    vWorldNormal = normalize(mat3(modelMatrix) * nLocal);
    #include <shadowmap_vertex>
    gl_Position = projectionMatrix * viewMatrix * worldPosition;
  }
`;

const FUR_SHELL_FRAGMENT_SHADER = /* glsl */ `
  #include <common>
  #include <packing>
  #include <shadowmap_pars_fragment>

  uniform int uActiveMaterialId;
  uniform float uUseMaterialIdMap;
  uniform sampler2D uMaterialIdMap;
  uniform vec4 uPaletteColorDenier[8];
  uniform float uUseColorOverride;
  uniform vec3 uColorOverride;

  uniform float uShellHeight;
  uniform float uFurDensity;
  uniform float uFurThickness;
  uniform float uShadowStrength;
  uniform float uUseDamageMap;
  uniform sampler2D uDamageMap;
  uniform float uUseLiquidMap;
  uniform sampler2D uLiquidMap;

  uniform vec3 uKeyLightDir;
  uniform vec3 uKeyLightColor;
  uniform vec3 uFillLightDir;
  uniform vec3 uFillLightColor;
  uniform vec3 uAmbientColor;
  uniform vec3 pmxRimColor1;
  uniform vec3 pmxRimColor2;
  uniform float pmxRimIntensity1;
  uniform float pmxRimIntensity2;
  uniform vec3 pmxRimDirection1;
  uniform vec3 pmxRimDirection2;
  uniform float uCuffV;
  uniform float uRolled;

  varying vec2 vUv;
  varying vec3 vWorldNormal;
  varying vec3 vWorldPos;
  varying float vFurStretch;

  float decodeMatId(float rNorm) {
    float rByte = floor(rNorm * 255.0 + 0.5);
    if (rByte <= 7.5) return clamp(rByte, 0.0, 7.0);
    return clamp(floor((rByte / 256.0) * 8.0), 0.0, 7.0);
  }

  // 稳定 2D 伪随机哈希（无平台精度漂移）
  vec2 hash22(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.xx + p3.yz) * p3.zy);
  }

  void main() {
    // 1. 仅在毛绒材质槽（ID=5）区域绘制毛绒壳层，其余分区像素直接剔除
    float matId = float(uActiveMaterialId);
    if (uUseMaterialIdMap > 0.5) {
      vec4 idSample = texture2D(uMaterialIdMap, vUv);
      matId = decodeMatId(idSample.r);
      if (idSample.b <= 0.05) discard;
    }
    if (abs(matId - 5.0) > 0.5) {
      discard;
    }
    if (uUseDamageMap > 0.5) {
      vec4 furDmg = texture2D(uDamageMap, vUv);
      if (furDmg.g < 0.55 || furDmg.r < 0.35) discard;
    }

    vec3 N = normalize(vWorldNormal);
    if (!gl_FrontFacing) N = -N;
    vec3 V = normalize(cameraPosition - vWorldPos);
    float ndotv = clamp(dot(N, V), 0.02, 1.0);
    float grazing = pow(1.0 - ndotv, 1.4);

    // 2. 高频毛簇晶格 + 掠射角抗分层填缝 + 锥形收尖裁剪（根部密实，尖端细软蓬松）
    vec2 furUv = vUv * vec2(uFurDensity, uFurDensity * 1.45);
    vec2 cell = floor(furUv);
    vec2 local = fract(furUv) - 0.5;
    vec2 rnd = hash22(cell);
    // 每簇毛在单元内微偏移 + 轻微卷曲抖动，消除网格规律感（限制偏移量防止粗根被晶格边界裁平）
    vec2 jitter = (rnd - 0.5) * 0.26;
    float strandHeight = mix(0.42, 1.0, fract(rnd.x * 7.13 + rnd.y * 13.37));
    if (uShellHeight > strandHeight) {
      discard;
    }

    float normH = clamp(uShellHeight / max(strandHeight, 0.05), 0.0, 1.0);
    float dist = length(local - jitter);
    // 根部饱满粗壮，中上段至尖端按 pow(normH, 1.35) 柔顺收尖；受拉扯时毛簇微微稀疏露出底布
    float furThin = 1.0 - clamp(vFurStretch - 1.0, 0.0, 0.8) * 0.28;
    float radius = mix(uFurThickness * 0.72, 0.07, pow(normH, 1.35)) * mix(1.0, 1.32, grazing) * furThin;
    if (dist > radius) {
      discard;
    }

    // 3. 采样主/补光原生软阴影，与丝袜主体保持一致的投影遮挡
    float keyShadow = 1.0;
    float fillShadow = 1.0;
    #if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 0
      keyShadow = getShadow(
        directionalShadowMap[ 0 ],
        directionalLightShadows[ 0 ].shadowMapSize,
        directionalLightShadows[ 0 ].shadowBias,
        directionalLightShadows[ 0 ].shadowRadius,
        vDirectionalShadowCoord[ 0 ]
      );
      #if NUM_DIR_LIGHT_SHADOWS > 1
        fillShadow = getShadow(
          directionalShadowMap[ 1 ],
          directionalLightShadows[ 1 ].shadowMapSize,
          directionalLightShadows[ 1 ].shadowBias,
          directionalLightShadows[ 1 ].shadowRadius,
          vDirectionalShadowCoord[ 1 ]
        );
      #endif
    #endif

    // 4. 根部 AO + 尖端逆光绒毛柔光（与主布料 PBR 场景光严格一致）
    vec3 baseCol = (uUseColorOverride > 0.5 && uUseMaterialIdMap < 0.5)
      ? uColorOverride
      : uPaletteColorDenier[5].rgb;
    // 同一簇毛叠加微弱色差提升蓬松层次
    baseCol *= mix(0.90, 1.08, rnd.y);

    // 半兰伯特包裹漫反射（模拟毛绒纤维多次散射，避免硬黑背光）
    float keyWrap = clamp((dot(N, uKeyLightDir) + 0.45) / 1.45, 0.0, 1.0);
    float fillWrap = clamp((dot(N, uFillLightDir) + 0.45) / 1.45, 0.0, 1.0);
    float rootAo = mix(0.36, 1.0, pow(uShellHeight, 0.62));
    float rim = pow(1.0 - ndotv, 2.2) * mix(0.18, 0.65, normH);

    float shdDirect = clamp(uShadowStrength, 0.0, 1.0);
    float effKeyShd = mix(1.0, keyShadow, shdDirect);
    float effFillShd = mix(1.0, fillShadow, shdDirect);
    float shdAmbientMul = mix(1.0, 0.50, clamp(uShadowStrength - 1.0, 0.0, 0.5) * 2.0 * (1.0 - keyShadow));

    vec3 lit = baseCol * (
      uAmbientColor * 0.62 * shdAmbientMul
      + uKeyLightColor * keyWrap * 0.72 * effKeyShd
      + uFillLightColor * fillWrap * 0.45 * effFillShd
    );
    lit += mix(baseCol + vec3(0.22), vec3(1.0), 0.38) * uKeyLightColor * rim * 0.42 * effKeyShd;
    float pmxRimEdge = smoothstep(0.35, 0.8, 1.0 - ndotv);
    lit += pmxRimEdge * (
      pmxRimColor1 * pmxRimIntensity1 * max(dot(N, normalize(pmxRimDirection1)), 0.0) +
      pmxRimColor2 * pmxRimIntensity2 * max(dot(N, normalize(pmxRimDirection2)), 0.0)
    );
    lit *= rootAo;

    // 毛绒外壳湿水联动：吸水压暗毛色并叠加轻微泡沫白膜
    if (uUseLiquidMap > 0.5) {
      vec4 wet = texture2D(uLiquidMap, vUv);
      float soaked = clamp(wet.r * 1.45 + wet.g * 0.8, 0.0, 1.0);
      float foam = clamp(wet.b * 2.0 - 1.0, 0.0, 1.0);
      lit *= (1.0 - 0.42 * soaked);
      lit = mix(lit, vec3(0.88, 0.92, 0.97) * (uAmbientColor * 0.6 + uKeyLightColor * 0.45 * effKeyShd), foam * 0.65);
    }

    // 尖端边缘柔化，根部保持扎实饱满、减少切片阶梯感
    float edgeSoft = 1.0 - smoothstep(radius * 0.72, radius, dist);
    float alpha = clamp(edgeSoft * mix(0.95, 0.62, normH), 0.15, 0.98);

    gl_FragColor = vec4(lit, alpha);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

/**
 * 基于主 PBR 材质创建多 Pass 顶点外扩毛绒壳层材质组（共享调色板/ID贴图/灯光 uniform 引用）
 * @param {object} THREE
 * @param {object} baseMaterial createFabricPbrMaterial 返回的主材质
 * @param {object} [options]
 * @returns {{ materials: object[], sharedUniforms: object, applyConfig: Function, dispose: Function }}
 */
export function createFurShellMaterials(THREE, baseMaterial, options = {}) {
  const maxLayers = Math.max(4, Math.min(MAX_FUR_SHELL_LAYERS, options.maxLayers ?? MAX_FUR_SHELL_LAYERS));
  const initial = resolveFurShellParams(options);
  const sharedUniforms = {
    uFurLength: { value: initial.furLength },
    uFurDensity: { value: initial.density },
    uFurThickness: { value: initial.thickness },
    uFurGravity: { value: initial.gravity },
  };
  const bu = baseMaterial.uniforms;
  const materials = [];

  for (let i = 0; i < maxLayers; i++) {
    // 先克隆独立的 Three.js 灯光/阴影槽位，再挂载共享引用，兼顾阴影接收与零拷贝参数同步
    const shellUniforms = THREE.UniformsUtils.merge([THREE.UniformsLib.lights, {}]);
    shellUniforms.uActiveMaterialId = bu.uActiveMaterialId;
    shellUniforms.uUseMaterialIdMap = bu.uUseMaterialIdMap;
    shellUniforms.uMaterialIdMap = bu.uMaterialIdMap;
    shellUniforms.uPaletteColorDenier = bu.uPaletteColorDenier;
    shellUniforms.uUseColorOverride = bu.uUseColorOverride;
    shellUniforms.uColorOverride = bu.uColorOverride;
    shellUniforms.uKeyLightDir = bu.uKeyLightDir;
    shellUniforms.uKeyLightColor = bu.uKeyLightColor;
    shellUniforms.uFillLightDir = bu.uFillLightDir;
    shellUniforms.uFillLightColor = bu.uFillLightColor;
    shellUniforms.uAmbientColor = bu.uAmbientColor;
    shellUniforms.pmxRimColor1 = bu.pmxRimColor1;
    shellUniforms.pmxRimColor2 = bu.pmxRimColor2;
    shellUniforms.pmxRimIntensity1 = bu.pmxRimIntensity1;
    shellUniforms.pmxRimIntensity2 = bu.pmxRimIntensity2;
    shellUniforms.pmxRimDirection1 = bu.pmxRimDirection1;
    shellUniforms.pmxRimDirection2 = bu.pmxRimDirection2;
    shellUniforms.uShadowStrength = bu.uShadowStrength;
    shellUniforms.uUseDamageMap = bu.uUseDamageMap;
    shellUniforms.uDamageMap = bu.uDamageMap;
    shellUniforms.uUseLiquidMap = bu.uUseLiquidMap;
    shellUniforms.uLiquidMap = bu.uLiquidMap;
    shellUniforms.uShellHeight = { value: (i + 1) / initial.layers };
    shellUniforms.uFurLength = sharedUniforms.uFurLength;
    shellUniforms.uFurDensity = sharedUniforms.uFurDensity;
    shellUniforms.uFurThickness = sharedUniforms.uFurThickness;
    shellUniforms.uFurGravity = sharedUniforms.uFurGravity;

    const mat = new THREE.ShaderMaterial({
      vertexShader: FUR_SHELL_VERTEX_SHADER,
      fragmentShader: FUR_SHELL_FRAGMENT_SHADER,
      lights: true,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -(i + 2),
      uniforms: shellUniforms,
    });
    materials.push(mat);
  }

  function applyConfig(cfg = {}) {
    const resolved = resolveFurShellParams(cfg);
    sharedUniforms.uFurLength.value = resolved.furLength;
    sharedUniforms.uFurDensity.value = resolved.density;
    sharedUniforms.uFurThickness.value = resolved.thickness;
    sharedUniforms.uFurGravity.value = resolved.gravity;
    for (let i = 0; i < materials.length; i++) {
      materials[i].uniforms.uShellHeight.value = Math.min(1.0, (i + 1) / resolved.layers);
    }
    return resolved;
  }

  function dispose() {
    for (const mat of materials) {
      mat.dispose?.();
    }
  }

  return { materials, sharedUniforms, applyConfig, dispose };
}

const LIQUID_FILM_VERTEX_SHADER = /* glsl */ `
  #include <common>
  #include <shadowmap_pars_vertex>

  uniform sampler2D uLiquidMap;
  uniform float uUseLiquidMap;
  uniform float uFilmDepth;

  varying vec2 vUv;
  varying vec3 vWorldNormal;
  varying vec3 vWorldPos;
  varying float vFilm;

  void main() {
    vUv = uv;
    float film = 0.0;
    if (uUseLiquidMap > 0.5) {
      film = texture2D(uLiquidMap, uv).g;
    }
    vFilm = film;

    // 参考 fabric-tear：按液膜厚度沿法线真实立体鼓起（厚黏液/牛奶形成可见 3D 凸起）
    vec3 displaced = position + normal * (film * uFilmDepth);
    vec4 worldPosition = modelMatrix * vec4(displaced, 1.0);
    vec3 transformedNormal = normalMatrix * normal;
    vWorldPos = worldPosition.xyz;
    vWorldNormal = normalize(mat3(modelMatrix) * normal);
    #include <shadowmap_vertex>
    gl_Position = projectionMatrix * viewMatrix * worldPosition;
  }
`;

const LIQUID_FILM_FRAGMENT_SHADER = /* glsl */ `
  #include <common>
  #include <packing>
  #include <shadowmap_pars_fragment>

  uniform sampler2D uLiquidMap;
  uniform float uUseLiquidMap;
  uniform vec2 uLiquidTexelSize;
  uniform vec3 uLiquidColor;
  uniform float uLiquidOpacity;
  uniform float uFilmDepth;
  uniform float uUseDamageMap;
  uniform sampler2D uDamageMap;
  uniform float uShadowStrength;

  uniform vec3 uKeyLightDir;
  uniform vec3 uKeyLightColor;
  uniform vec3 uFillLightDir;
  uniform vec3 uFillLightColor;
  uniform vec3 uAmbientColor;
  uniform vec3 pmxRimColor1;
  uniform vec3 pmxRimColor2;
  uniform float pmxRimIntensity1;
  uniform float pmxRimIntensity2;
  uniform vec3 pmxRimDirection1;
  uniform vec3 pmxRimDirection2;
  uniform float uCuffV;
  uniform float uRolled;

  varying vec2 vUv;
  varying vec3 vWorldNormal;
  varying vec3 vWorldPos;
  varying float vFilm;

  // 参考 fabric-tear shadeLiquidInterface：弯月面法线 + 双世界空间柔和面光源 + Fresnel(F0=0.0204)
  vec4 shadeLiquidInterface(
    vec3 N, vec3 V, vec3 L, vec3 tint, float opacity, float depthNorm, float keyShadow, float fillShadow
  ) {
    float nv = max(dot(N, V), 0.035);
    float nl = max(dot(N, L), 0.0);
    vec3 H = normalize(L + V);
    float nh = max(dot(N, H), 0.0);
    float vh = max(dot(V, H), 0.0);

    float body = smoothstep(0.06, 0.55, depthNorm);
    float rough = mix(0.38, 0.16, body);
    float a2 = pow(rough, 4.0);
    float denom = nh * nh * (a2 - 1.0) + 1.0;
    float D = a2 / max(PI * denom * denom, 1e-6);
    float k = pow(rough + 1.0, 2.0) * 0.125;
    float vis = 0.25 / max((nv * (1.0 - k) + k) * (nl * (1.0 - k) + k), 0.01);
    float fresnel = 0.0204 + 0.9796 * pow(1.0 - vh, 5.0);
    float direct = min(D * vis * fresnel * nl * 0.65, 0.45) * keyShadow;

    // 两个世界空间宽幅柔光灯源经弯曲液面法线反射，在液滴边缘形成流动弧形高光带
    vec3 R = reflect(-V, N);
    vec3 up = vec3(0.0, 1.0, 0.0);
    vec3 keyDir = normalize(L - 0.45 * up);
    vec3 lU = normalize(cross(up + vec3(0.001, 0.002, 0.003), keyDir));
    vec3 lV = cross(keyDir, lU);
    vec2 keyProj = vec2(dot(R, lU) / 0.18, dot(R, lV) / 0.48);
    float keyStrip = exp(-0.5 * dot(keyProj, keyProj)) * smoothstep(0.08, 0.38, dot(R, keyDir)) * keyShadow;

    vec3 fillDir = normalize(uFillLightDir + 0.25 * up);
    vec3 fU = normalize(cross(up + vec3(0.002, 0.001, 0.003), fillDir));
    vec3 fV = cross(fillDir, fU);
    vec2 fillProj = vec2(dot(R, fU) / 0.28, dot(R, fV) / 0.55);
    float fillStrip = exp(-0.5 * dot(fillProj, fillProj)) * smoothstep(0.05, 0.35, dot(R, fillDir)) * fillShadow;

    vec3 specRefl = uKeyLightColor * (direct + keyStrip * 0.72) + uFillLightColor * (fillStrip * 0.38);
    float edgeF = 0.0204 + 0.9796 * pow(1.0 - nv, 4.0);
    vec3 bodyDiffuse = tint * (uAmbientColor * 0.56 + uKeyLightColor * nl * 0.62 * keyShadow + uFillLightColor * 0.25 * fillShadow);

    // 浓稠/高不透液体（如牛奶、蜂蜜）呈现饱满体色；清透清水以高光反射为主
    float bodyAlpha = clamp(opacity * mix(0.45, 1.0, body), 0.0, 0.96);
    vec3 col = mix(bodyDiffuse, bodyDiffuse + specRefl, 1.0) + uAmbientColor * edgeF * 0.25;
    float outAlpha = clamp(max(bodyAlpha, clamp(length(specRefl) * 0.55 + edgeF * 0.45, 0.0, 0.92)), 0.0, 0.96);
    return vec4(col, outAlpha);
  }

  void main() {
    if (uUseLiquidMap < 0.5) discard;
    if (uUseDamageMap > 0.5 && texture2D(uDamageMap, vUv).g < 0.55) discard;

    vec4 wet = texture2D(uLiquidMap, vUv);
    float film = wet.g;
    // 锐利清晰的接触角液膜边缘（避免像模糊画笔）
    float coverage = smoothstep(0.025, 0.11, film);
    if (coverage < 0.005) discard;

    // 中心差分计算液膜弯月面坡度并扰动世界法线（Meniscus Slope Normal）
    float hL = texture2D(uLiquidMap, vUv - vec2(uLiquidTexelSize.x, 0.0)).g;
    float hR = texture2D(uLiquidMap, vUv + vec2(uLiquidTexelSize.x, 0.0)).g;
    float hD = texture2D(uLiquidMap, vUv - vec2(0.0, uLiquidTexelSize.y)).g;
    float hU = texture2D(uLiquidMap, vUv + vec2(0.0, uLiquidTexelSize.y)).g;
    vec2 grad = vec2(hR - hL, hU - hD) * (3.8 + uFilmDepth * 28.0);
    grad *= min(1.0, 1.4 / max(length(grad), 1e-5));

    vec3 baseN = normalize(vWorldNormal);
    if (!gl_FrontFacing) baseN = -baseN;
    vec3 upAxis = abs(baseN.y) < 0.95 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
    vec3 T = normalize(cross(upAxis, baseN));
    vec3 B = normalize(cross(baseN, T));
    vec3 N = normalize(baseN - T * grad.x - B * grad.y);
    vec3 V = normalize(cameraPosition - vWorldPos);

    float keyShadow = 1.0;
    float fillShadow = 1.0;
    #if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 0
      keyShadow = getShadow(
        directionalShadowMap[ 0 ],
        directionalLightShadows[ 0 ].shadowMapSize,
        directionalLightShadows[ 0 ].shadowBias,
        directionalLightShadows[ 0 ].shadowRadius,
        vDirectionalShadowCoord[ 0 ]
      );
      #if NUM_DIR_LIGHT_SHADOWS > 1
        fillShadow = getShadow(
          directionalShadowMap[ 1 ],
          directionalLightShadows[ 1 ].shadowMapSize,
          directionalLightShadows[ 1 ].shadowBias,
          directionalLightShadows[ 1 ].shadowRadius,
          vDirectionalShadowCoord[ 1 ]
        );
      #endif
    #endif
    float shdDirect = clamp(uShadowStrength, 0.0, 1.0);
    float effKeyShd = mix(1.0, keyShadow, shdDirect);
    float effFillShd = mix(1.0, fillShadow, shdDirect);

    vec4 optical = shadeLiquidInterface(
      N, V, normalize(uKeyLightDir), uLiquidColor, uLiquidOpacity, film, effKeyShd, effFillShd
    );
    gl_FragColor = vec4(optical.rgb, optical.a * coverage);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

/**
 * 创建 3D 立体鼓起液膜壳层材质（共享主材质的 uLiquidMap / uDamageMap / 阴影与场景光）
 * @param {object} THREE
 * @param {object} baseMaterial
 * @param {object} [options]
 */
export function createLiquidFilmMaterial(THREE, baseMaterial, options = {}) {
  const bu = baseMaterial.uniforms;
  const uniforms = THREE.UniformsUtils.merge([THREE.UniformsLib.lights, {}]);
  uniforms.uLiquidMap = bu.uLiquidMap;
  uniforms.uUseLiquidMap = bu.uUseLiquidMap;
  uniforms.uDamageMap = bu.uDamageMap;
  uniforms.uUseDamageMap = bu.uUseDamageMap;
  uniforms.uShadowStrength = bu.uShadowStrength;
  uniforms.uKeyLightDir = bu.uKeyLightDir;
  uniforms.uKeyLightColor = bu.uKeyLightColor;
  uniforms.uFillLightDir = bu.uFillLightDir;
  uniforms.uFillLightColor = bu.uFillLightColor;
  uniforms.uAmbientColor = bu.uAmbientColor;
  uniforms.uLiquidTexelSize = { value: new THREE.Vector2(1 / 96, 1 / 144) };
  uniforms.uLiquidColor = { value: new THREE.Vector3(...hexToLinearRgb(options.color || '#c8e8ff')) };
  uniforms.uLiquidOpacity = { value: options.opacity ?? 0.24 };
  uniforms.uFilmDepth = { value: options.filmDepth ?? 0.04 };

  return new THREE.ShaderMaterial({
    vertexShader: LIQUID_FILM_VERTEX_SHADER,
    fragmentShader: LIQUID_FILM_FRAGMENT_SHADER,
    lights: true,
    transparent: true,
    depthWrite: false,
    side: THREE.FrontSide,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -4,
    uniforms,
  });
}

// 丝袜投射阴影自定义深度着色器（支持条纹/渔网/蕾丝花纹、破洞与卷边横条半透明 Bayer 抖动投影）
const FABRIC_DEPTH_VERTEX_SHADER = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const FABRIC_DEPTH_FRAGMENT_SHADER = /* glsl */ `
  #include <common>
  #include <packing>

  uniform int uActiveMaterialId;
  uniform vec4 uPaletteColorDenier[8];
  uniform float uUseDenierOverride;
  uniform float uDenierOverride;
  uniform float uGlobalOpaqueLock;
  uniform float uUsePatternMap;
  uniform float uPatternCutout;
  uniform vec2 uPatternRepeat;
  uniform sampler2D uPatternMap;
  uniform float uUseDamageMap;
  uniform sampler2D uDamageMap;
  uniform float uCuffV;
  uniform float uRolled;

  varying vec2 vUv;

  float lookupDenier(float id) {
    float d = 40.0;
    for (int i = 0; i < 8; i++) {
      float w = 1.0 - step(0.5, abs(id - float(i)));
      d = mix(d, uPaletteColorDenier[i].a, w);
    }
    return d;
  }

  // 4x4 Bayer 有序抖动矩阵（配合 PCFSoftShadowMap 实现平滑半透明条纹/花纹投影）
  float bayer4x4(vec2 p) {
    vec2 m = mod(floor(p), 4.0);
    float x = m.x;
    float y = m.y;
    float idx = x + y * 4.0;
    float b = 0.0;
    if (idx < 0.5) b = 0.0;
    else if (idx < 1.5) b = 8.0;
    else if (idx < 2.5) b = 2.0;
    else if (idx < 3.5) b = 10.0;
    else if (idx < 4.5) b = 12.0;
    else if (idx < 5.5) b = 4.0;
    else if (idx < 6.5) b = 14.0;
    else if (idx < 7.5) b = 6.0;
    else if (idx < 8.5) b = 3.0;
    else if (idx < 9.5) b = 11.0;
    else if (idx < 10.5) b = 1.0;
    else if (idx < 11.5) b = 9.0;
    else if (idx < 12.5) b = 15.0;
    else if (idx < 13.5) b = 7.0;
    else if (idx < 14.5) b = 13.0;
    else b = 5.0;
    return (b + 0.5) / 16.0;
  }

  void main() {
    // 1. 破洞镂空：破洞处允许光线穿透照射腿部皮肤
    float weaveMask = 1.0;
    if (uUseDamageMap > 0.5) {
      vec4 dmg = texture2D(uDamageMap, vUv);
      float surviving = dmg.r;
      float opening = 1.0 - dmg.g;
      if (opening > 0.52 && surviving < 0.25) {
        discard;
      }
      weaveMask *= mix(1.0, surviving, opening * 0.85);
    }

    // 2. 条纹 / 渔网 / 蕾丝 / 波点花纹遮光率
    float denier = uUseDenierOverride > 0.5 ? uDenierOverride : lookupDenier(float(uActiveMaterialId));
    float den01 = clamp((denier - 8.0) / 92.0, 0.0, 1.0);
    float shadowAlpha = uGlobalOpaqueLock > 0.5 ? 1.0 : (0.28 + 0.70 * pow(den01, 0.72));

    if (uUsePatternMap > 0.5) {
      vec4 pat = texture2D(uPatternMap, vUv * uPatternRepeat);
      if (uPatternCutout > 0.5) {
        if (pat.r < 0.14) discard;
        shadowAlpha = clamp(shadowAlpha * mix(0.2, 1.25, pat.r), 0.0, 1.0);
      } else {
        // 竖条纹 / 波点：深条纹更遮光，浅缝隙更透光，投射清晰条纹阴影
        shadowAlpha = clamp(shadowAlpha * mix(0.32, 1.32, pat.r), 0.15, 1.0);
      }
    }

    // 3. 袜口双道罗口横条与卷边多层堆叠增厚遮光
    float rolled = clamp(uRolled, 0.0, 1.0);
    float cuffDist = (uCuffV - vUv.y) * 3.92;
    if (cuffDist >= -0.02) {
      float rimWidth = 1.0 - 0.62 * rolled;
      float trim = (1.0 - smoothstep(0.114 * rimWidth, 0.122 * rimWidth, cuffDist))
                 * (1.0 - smoothstep(0.03, 0.42, rolled));
      float p1 = exp(-pow((cuffDist - 0.012) / 0.006, 2.0));
      float p2 = exp(-pow((cuffDist - 0.102) / 0.005, 2.0));
      shadowAlpha = mix(shadowAlpha, max(shadowAlpha, 0.82 + 0.16 * (p1 + p2)), trim);
    }
    if (rolled > 0.005) {
      float onRoll = step(uCuffV, vUv.y);
      float bunch = max(onRoll * clamp(rolled * 2.2, 0.35, 1.0), rolled * exp(-max(0.0, cuffDist) * 22.0));
      shadowAlpha = mix(shadowAlpha, 0.92, bunch * 0.75);
    }

    shadowAlpha *= weaveMask;
    if (shadowAlpha < bayer4x4(gl_FragCoord.xy)) {
      discard;
    }

    gl_FragColor = packDepthToRGBA(gl_FragCoord.z);
  }
`;

/**
 * 创建与主 PBR 材质零拷贝共享 uniform 的自定义阴影深度材质，
 * 支持丝袜竖条纹、渔网、蕾丝、破洞与卷边横条的真实投影。
 * @param {object} THREE
 * @param {object} baseMaterial createFabricPbrMaterial 实例
 */
export function createFabricDepthMaterial(THREE, baseMaterial) {
  const bu = baseMaterial.uniforms;
  const uniforms = {
    uActiveMaterialId: bu.uActiveMaterialId,
    uPaletteColorDenier: bu.uPaletteColorDenier,
    uUseDenierOverride: bu.uUseDenierOverride,
    uDenierOverride: bu.uDenierOverride,
    uGlobalOpaqueLock: bu.uGlobalOpaqueLock,
    uUsePatternMap: bu.uUsePatternMap,
    uPatternCutout: bu.uPatternCutout,
    uPatternRepeat: bu.uPatternRepeat,
    uPatternMap: bu.uPatternMap,
    uUseDamageMap: bu.uUseDamageMap,
    uDamageMap: bu.uDamageMap,
    uCuffV: bu.uCuffV,
    uRolled: bu.uRolled,
  };
  return new THREE.ShaderMaterial({
    vertexShader: FABRIC_DEPTH_VERTEX_SHADER,
    fragmentShader: FABRIC_DEPTH_FRAGMENT_SHADER,
    side: THREE.DoubleSide,
    uniforms,
  });
}
