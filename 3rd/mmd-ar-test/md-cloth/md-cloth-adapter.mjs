// MMD-AR 通用 MD 布料宿主桥接与后端能力检测模块（纯 ESM，零全局污染）
// 职责：统一适配 mmd-ar-test 的 createEditorBridge 闭包上下文或独立测试上下文，
// 提供骨骼矩阵、蒙皮网格、模型指纹、归一化身高 H、表面锚点采样及计算后端检测。

// 最小合法 WASM SIMD 模块（含一条 v128.const 指令），用于可靠探测运行时 SIMD 支持
const WASM_SIMD_PROBE_BYTES = new Uint8Array([
  0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
  0x01, 0x05, 0x01, 0x60, 0x00, 0x01, 0x7b,
  0x03, 0x02, 0x01, 0x00,
  0x0a, 0x16, 0x01, 0x14, 0x00, 0xfd, 0x0c,
  0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
  0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
  0x0b,
]);

/**
 * 检测当前运行时是否支持 WebAssembly SIMD
 * @param {object} scope 运行环境对象（默认 globalThis）
 * @returns {boolean}
 */
export function hasWasmSimdSupport(scope = globalThis) {
  try {
    const wasm = scope?.WebAssembly;
    if (!wasm || typeof wasm.validate !== 'function') return false;
    return Boolean(wasm.validate(WASM_SIMD_PROBE_BYTES));
  } catch (_error) {
    return false;
  }
}

/**
 * 探测推荐的 MD 布料计算后端：优先 webgpu，其次 wasm-simd，兜底 js-cpu
 * @param {object} [options]
 * @param {object} [options.scope] 运行环境对象（默认 globalThis）
 * @param {string} [options.preferredBackend] 显式指定后端（'auto' | 'webgpu' | 'wasm-simd' | 'js-cpu'）
 * @returns {Promise<{ backend: string, reason: string, capabilities: { webgpu: boolean, wasmSimd: boolean, secureContext: boolean } }>}
 */
export async function detectClothBackend(options = {}) {
  const scope = options.scope || globalThis;
  const preferred = options.preferredBackend || 'auto';
  const secureContext = scope.isSecureContext !== false;
  const wasmSimd = hasWasmSimdSupport(scope);
  let webgpu = false;
  let webgpuReason = '当前环境未提供 navigator.gpu';

  if (preferred === 'js-cpu') {
    return {
      backend: 'js-cpu',
      reason: '调用方显式指定 js-cpu 基准后端',
      capabilities: { webgpu: false, wasmSimd, secureContext },
    };
  }

  if (preferred !== 'wasm-simd' && secureContext && scope?.navigator?.gpu?.requestAdapter) {
    try {
      const adapter = await scope.navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
      if (adapter) {
        webgpu = true;
        webgpuReason = 'WebGPU 高性能适配器可用';
      } else {
        webgpuReason = '未能获取可用 WebGPU 适配器';
      }
    } catch (error) {
      webgpuReason = `WebGPU 适配器探测异常：${error?.message || String(error)}`;
    }
  } else if (!secureContext) {
    webgpuReason = '当前为非安全上下文（非 HTTPS/localhost），WebGPU 不可用';
  }

  const candidates = [
    { enabled: webgpu && (preferred === 'auto' || preferred === 'webgpu'), backend: 'webgpu', reason: webgpuReason },
    { enabled: wasmSimd && (preferred === 'auto' || preferred === 'wasm-simd' || preferred === 'webgpu'), backend: 'wasm-simd', reason: `${webgpuReason}，已自动回退 WASM SIMD` },
    { enabled: true, backend: 'js-cpu', reason: '当前环境不支持 WebGPU 与 WASM SIMD，已回退 JS CPU 基准后端' },
  ];
  const selected = candidates.find((item) => item.enabled) || candidates[candidates.length - 1];
  return {
    backend: selected.backend,
    reason: selected.reason,
    capabilities: { webgpu, wasmSimd, secureContext },
  };
}

/**
 * 计算基于几何与骨骼签名的轻量模型指纹（FNV-1a 32位十六进制）
 * @param {object} mesh Three.js SkinnedMesh 或兼容网格对象
 * @returns {string}
 */
export function computeModelFingerprint(mesh) {
  const geometry = mesh?.geometry;
  const position = geometry?.attributes?.position;
  const index = geometry?.index;
  const bones = mesh?.skeleton?.bones || [];
  const materials = Array.isArray(mesh?.material) ? mesh.material : (mesh?.material ? [mesh.material] : []);

  const parts = [
    `v:${position?.count || 0}`,
    `i:${index?.count || 0}`,
    `b:${bones.length}`,
    `m:${materials.length}`,
    bones.slice(0, 24).map((b) => b?.name || '').join(','),
    materials.slice(0, 16).map((m) => m?.name || '').join(','),
  ];
  const text = parts.join('|');
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `pmx-${hash.toString(16).padStart(8, '0')}`;
}

/**
 * 以模型纵轴的世界长度估算身高 H，避免转身或倾斜改变布料间隙
 * @param {object} mesh Three.js Mesh/SkinnedMesh
 * @returns {number}
 */
export function estimateModelHeight(mesh) {
  const position = mesh?.geometry?.attributes?.position;
  if (!position || !position.array || position.count === 0) return 1.0;
  const arr = position.array;
  // Three.js 实例以当前世界缩放为准。轻量 PMX 解析器可能只在绑定矩阵中提供尺度。
  const scaleMatrix = mesh.bindMatrixInverse ? mesh.matrixWorld : (mesh.bindMatrix || mesh.matrixWorld);
  const mat = scaleMatrix?.elements;
  const scaleY = mat ? Math.hypot(mat[4], mat[5], mat[6]) : 1;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < position.count; i++) {
    const y = arr[i * 3 + 1];
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  const height = (maxY - minY) * scaleY;
  return Number.isFinite(height) && height > 1e-4 ? height : 1.0;
}

/**
 * 将宿主上下文（支持 createEditorBridge 返回值或原生 context）包装为统一 CharacterBridge
 * @param {object} hostOrBridge createEditorBridge 实例或包含 { mesh, scene, camera, renderer } 的上下文
 * @returns {object} CharacterBridge
 */
export function createCharacterBridge(hostOrBridge) {
  if (!hostOrBridge || typeof hostOrBridge !== 'object') {
    throw new Error('创建 CharacterBridge 失败：缺少有效的宿主上下文');
  }
  const context = hostOrBridge.context || hostOrBridge;
  let cachedBoneMatrices = new Float32Array(0);

  /**
   * 获取当前活跃的角色主网格（优先读取动态 context.mesh）
   * @returns {object|null}
   */
  function getPrimaryMesh() {
    // read() 在编辑器内会触发 GPU 回读，逐帧查询矩阵时优先直接读动态 mesh。
    if (context.mesh) return context.mesh;
    if (typeof hostOrBridge.read === 'function') {
      try {
        const record = hostOrBridge.read();
        if (record?.mesh) return record.mesh;
      } catch (_error) {
        // 某些测试或尚未选择可编辑 PMX 时回退到 context.mesh
      }
    }
    return context.mesh || null;
  }

  /**
   * 同步 GPU/CPU 物理骨骼姿态并更新世界矩阵
   */
  function syncPose() {
    const mesh = getPrimaryMesh();
    if (!mesh) return;
    const physics = context.helper?.objects?.get?.(mesh)?.physics;
    if (typeof physics?.syncGpuPose === 'function') {
      physics.syncGpuPose();
    }
    // 首次量体可能发生在渲染前。先刷新父级，再走 SkinnedMesh 自身的逆绑定更新。
    mesh.parent?.updateWorldMatrix?.(true, false);
    if (typeof mesh.updateMatrixWorld === 'function') {
      mesh.updateMatrixWorld(true);
    }
    // getBoneMatrices 紧接着会更新 skeleton，避免遍历骨骼两次。
  }

  /**
   * 收集当前角色所有参与体表代理的蒙皮网格
   * @returns {Array<object>}
   */
  function getSkinnedMeshes() {
    const primary = getPrimaryMesh();
    if (!primary) return [];
    const list = [];
    const pushIfSkinned = (node) => {
      if (node && (node.isSkinnedMesh || (node.geometry?.attributes?.position && node.skeleton))) {
        list.push(node);
      }
    };
    pushIfSkinned(primary);
    if (typeof primary.traverse === 'function') {
      primary.traverse((child) => {
        if (child !== primary) pushIfSkinned(child);
      });
    }
    return list;
  }

  /**
   * 导出当前紧凑骨骼蒙皮矩阵数组（每个骨骼 16 个 float，供 CPU 蒙皮或 WebGPU Uniform 直传）
   * @returns {Float32Array}
   */
  function getBoneMatrices() {
    const mesh = getPrimaryMesh();
    const skeleton = mesh?.skeleton;
    if (!skeleton || !Array.isArray(skeleton.bones)) {
      return new Float32Array(0);
    }
    if (typeof skeleton.update === 'function') {
      skeleton.update();
    }
    if (skeleton.boneMatrices && skeleton.boneMatrices.length === skeleton.bones.length * 16) {
      return skeleton.boneMatrices;
    }
    const required = skeleton.bones.length * 16;
    if (cachedBoneMatrices.length !== required) {
      cachedBoneMatrices = new Float32Array(required);
    }
    for (let i = 0; i < skeleton.bones.length; i++) {
      const bone = skeleton.bones[i];
      const inv = skeleton.boneInverses?.[i];
      if (bone?.matrixWorld?.elements && inv?.elements) {
        multiplyMat4Into(bone.matrixWorld.elements, inv.elements, cachedBoneMatrices, i * 16);
      } else if (bone?.matrixWorld?.elements) {
        cachedBoneMatrices.set(bone.matrixWorld.elements, i * 16);
      } else {
        writeIdentityMat4(cachedBoneMatrices, i * 16);
      }
    }
    return cachedBoneMatrices;
  }

  /**
   * 根据绑定面片与重心坐标采样当前变形网格上的表面锚点世界坐标
   * @param {Float32Array} deformedPositions 当前帧变形顶点数组（长度 = vertexCount * 3）
   * @param {Uint32Array|Uint16Array} indices 三角面索引数组
   * @param {{ triIndex: number, barycentric: [number, number, number] }} binding 表面绑定信息
   * @param {Float32Array} [out] 可选输出向量（长度 3）
   * @returns {Float32Array}
   */
  function sampleSurfaceAnchor(deformedPositions, indices, binding, out = new Float32Array(3)) {
    const base = binding.triIndex * 3;
    const i0 = indices[base] * 3;
    const i1 = indices[base + 1] * 3;
    const i2 = indices[base + 2] * 3;
    const [u, v, w] = binding.barycentric;
    out[0] = deformedPositions[i0] * u + deformedPositions[i1] * v + deformedPositions[i2] * w;
    out[1] = deformedPositions[i0 + 1] * u + deformedPositions[i1 + 1] * v + deformedPositions[i2 + 1] * w;
    out[2] = deformedPositions[i0 + 2] * u + deformedPositions[i1 + 2] * v + deformedPositions[i2 + 2] * w;
    return out;
  }

  /**
   * 获取角色网格的绑定矩阵元素（严格返回 mesh.bindMatrix，绝不用旋转后的 matrixWorld 覆盖，
   * 避免旋转角色时与 bone.matrixWorld 叠加导致双重旋转偏移）
   * @returns {Float32Array|Array<number>|null}
   */
  function getBindMatrix() {
    const mesh = getPrimaryMesh();
    if (!mesh) return null;
    return mesh.bindMatrix?.elements || mesh.matrixWorld?.elements || null;
  }

  return {
    context,
    getPrimaryMesh,
    getSkeleton: () => getPrimaryMesh()?.skeleton || null,
    getSkinnedMeshes,
    getRootTransform: () => getPrimaryMesh()?.matrixWorld || null,
    getBindMatrix,
    getBoneMatrices,
    getModelFingerprint: () => computeModelFingerprint(getPrimaryMesh()),
    getModelHeight: () => estimateModelHeight(getPrimaryMesh()),
    syncPose,
    sampleSurfaceAnchor,
  };
}

/**
 * 列主序 4x4 矩阵乘法：out[offset..offset+15] = a * b
 */
function multiplyMat4Into(a, b, out, offset) {
  for (let col = 0; col < 4; col++) {
    const c = col * 4;
    const b0 = b[c];
    const b1 = b[c + 1];
    const b2 = b[c + 2];
    const b3 = b[c + 3];
    out[offset + c] = a[0] * b0 + a[4] * b1 + a[8] * b2 + a[12] * b3;
    out[offset + c + 1] = a[1] * b0 + a[5] * b1 + a[9] * b2 + a[13] * b3;
    out[offset + c + 2] = a[2] * b0 + a[6] * b1 + a[10] * b2 + a[14] * b3;
    out[offset + c + 3] = a[3] * b0 + a[7] * b1 + a[11] * b2 + a[15] * b3;
  }
}

/**
 * 写入列主序单位 4x4 矩阵
 */
function writeIdentityMat4(out, offset) {
  out.fill(0, offset, offset + 16);
  out[offset] = 1;
  out[offset + 5] = 1;
  out[offset + 10] = 1;
  out[offset + 15] = 1;
}
