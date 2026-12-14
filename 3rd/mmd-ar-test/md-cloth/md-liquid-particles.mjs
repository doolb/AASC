// MMD-AR 丝袜喷射液柱粒子束与湿润拉丝液桥渲染模块（纯 ESM，Three.js r160 兼容）
// 职责：
// 1. 泼洒液体时从镜头前方向丝袜落点发射空中水柱/水花粒子束（InstancedMesh 池，静止零开销）；
// 2. 拉扯湿润/黏液丝袜离腿时，在丝袜拉起补丁与腿表 restPositions 之间动态拉伸细长拉丝液桥（LineSegments）。

const MAX_SPRAY_PARTICLES = 96;
const MAX_BRIDGE_SEGMENTS = 12;

/**
 * 创建喷射液柱粒子束与湿润拉丝液桥控制器（挂载在角色局部空间 mesh 下）
 * @param {object} THREE
 * @param {object} [options]
 */
export function createLiquidParticles(THREE, options = {}) {
  const group = new THREE.Group();
  group.name = 'md-cloth-liquid-particles';

  // 1. 空中喷射水柱/水花粒子池（InstancedMesh）
  const sprayGeo = new THREE.SphereGeometry(1, 8, 6);
  const sprayMat = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color(options.color || '#c8e8ff'),
    roughness: 0.14,
    metalness: 0,
    transparent: true,
    opacity: 0.72,
    clearcoat: 1.0,
    depthWrite: false,
  });
  const sprayMesh = new THREE.InstancedMesh(sprayGeo, sprayMat, MAX_SPRAY_PARTICLES);
  sprayMesh.name = 'md-cloth-spray-particles';
  sprayMesh.frustumCulled = false;
  sprayMesh.visible = false;
  sprayMesh.count = 0;
  sprayMesh.renderOrder = 60;
  group.add(sprayMesh);

  // 2. 湿润/黏液拉丝液桥（LineSegments，每条液桥由起止两点组成）
  const bridgePositions = new Float32Array(MAX_BRIDGE_SEGMENTS * 2 * 3);
  const bridgeGeo = new THREE.BufferGeometry();
  const bridgePosAttr = new THREE.BufferAttribute(bridgePositions, 3);
  bridgePosAttr.setUsage?.(THREE.DynamicDrawUsage);
  bridgeGeo.setAttribute('position', bridgePosAttr);
  const bridgeMat = new THREE.LineBasicMaterial({
    color: new THREE.Color(options.color || '#dff4ff'),
    transparent: true,
    opacity: 0.62,
    depthWrite: false,
  });
  const bridgeMesh = new THREE.LineSegments(bridgeGeo, bridgeMat);
  bridgeMesh.name = 'md-cloth-liquid-bridges';
  bridgeMesh.frustumCulled = false;
  bridgeMesh.visible = false;
  bridgeMesh.renderOrder = 61;
  group.add(bridgeMesh);

  const particles = [];
  const mat4 = new THREE.Matrix4();
  const posV = new THREE.Vector3();
  const quat = new THREE.Quaternion();
  const scaleV = new THREE.Vector3();
  let activeBridgeCount = 0;

  /**
   * 发射一束从 origin 射向 target 的液体喷雾/水柱粒子，并在落点生成微溅射水花
   */
  function emitSpray(origin, target, params = {}) {
    if (!Array.isArray(origin) || !Array.isArray(target)) return;
    const modelHeight = Math.max(0.5, Number(params.modelHeight) || 16.5);
    const count = Math.max(3, Math.min(18, params.count ?? 10));
    const color = params.color || '#c8e8ff';
    const opacity = Math.max(0.38, Math.min(0.95, (params.opacity ?? 0.35) * 0.8 + 0.35));
    sprayMat.color.set(color);
    sprayMat.opacity = opacity;

    const dx = target[0] - origin[0];
    const dy = target[1] - origin[1];
    const dz = target[2] - origin[2];
    const dist = Math.max(1e-3, Math.hypot(dx, dy, dz));
    const speed = Math.max(modelHeight * 2.4, dist * 5.2);

    // 1) 空中液柱飞向落点
    const streamCount = Math.ceil(count * 0.65);
    for (let i = 0; i < streamCount; i++) {
      const spread = modelHeight * 0.015;
      const jitter = (i / Math.max(1, streamCount)) * 0.16;
      const p = {
        x: origin[0] + dx * jitter + (Math.random() - 0.5) * spread,
        y: origin[1] + dy * jitter + (Math.random() - 0.5) * spread,
        z: origin[2] + dz * jitter + (Math.random() - 0.5) * spread,
        vx: (dx / dist) * speed * (0.9 + Math.random() * 0.2),
        vy: (dy / dist) * speed * (0.9 + Math.random() * 0.2) + modelHeight * 0.12,
        vz: (dz / dist) * speed * (0.9 + Math.random() * 0.2),
        radius: modelHeight * (0.0028 + Math.random() * 0.0026),
        age: 0,
        maxAge: Math.min(0.42, (dist / speed) * 1.15),
      };
      if (particles.length >= MAX_SPRAY_PARTICLES) particles.shift();
      particles.push(p);
    }

    // 2) 落点微溅射水花
    const splashCount = count - streamCount;
    for (let i = 0; i < splashCount; i++) {
      const ang = Math.random() * Math.PI * 2;
      const outSpd = modelHeight * (0.28 + Math.random() * 0.45);
      const p = {
        x: target[0],
        y: target[1],
        z: target[2],
        vx: Math.cos(ang) * outSpd,
        vy: modelHeight * (0.25 + Math.random() * 0.4),
        vz: Math.sin(ang) * outSpd,
        radius: modelHeight * (0.0022 + Math.random() * 0.002),
        age: 0,
        maxAge: 0.28 + Math.random() * 0.16,
      };
      if (particles.length >= MAX_SPRAY_PARTICLES) particles.shift();
      particles.push(p);
    }
  }

  /**
   * 推进喷射粒子物理并更新 InstancedMesh（无粒子时隐藏，零 draw call）
   */
  function step(dt = 1 / 60, modelHeight = 16.5) {
    if (particles.length === 0) {
      sprayMesh.visible = false;
      sprayMesh.count = 0;
      return;
    }
    const clampedDt = Math.min(Math.max(dt, 1 / 240), 0.04);
    const gravity = modelHeight * 2.4;
    for (let i = particles.length - 1; i >= 0; i--) {
      const p = particles[i];
      p.age += clampedDt;
      if (p.age >= p.maxAge) {
        particles.splice(i, 1);
        continue;
      }
      p.vy -= gravity * clampedDt;
      p.x += p.vx * clampedDt;
      p.y += p.vy * clampedDt;
      p.z += p.vz * clampedDt;
    }
    if (particles.length === 0) {
      sprayMesh.visible = false;
      sprayMesh.count = 0;
      return;
    }
    const cnt = Math.min(MAX_SPRAY_PARTICLES, particles.length);
    for (let i = 0; i < cnt; i++) {
      const p = particles[i];
      const fade = 1 - p.age / p.maxAge;
      const r = p.radius * (0.55 + 0.45 * fade);
      posV.set(p.x, p.y, p.z);
      scaleV.set(r, r * 1.35, r);
      mat4.compose(posV, quat, scaleV);
      sprayMesh.setMatrixAt(i, mat4);
    }
    sprayMesh.count = cnt;
    sprayMesh.instanceMatrix.needsUpdate = true;
    sprayMesh.visible = true;
  }

  /**
   * 拉扯湿润/黏液丝袜离开腿部时，在拉起补丁与腿表 restPositions 之间动态生成细长液丝桥
   */
  function updateBridges(garment, liquidSolver, grabState, modelHeight = 16.5) {
    if (!garment || !liquidSolver || !grabState) {
      activeBridgeCount = 0;
      bridgeMesh.visible = false;
      return 0;
    }
    const stats = liquidSolver.getStats();
    if (stats.onMesh < 0.4) {
      activeBridgeCount = 0;
      bridgeMesh.visible = false;
      return 0;
    }

    const pos = garment.positions;
    const rest = garment.restPositions;
    const airGap = garment.state?.airGap;
    if (!pos || !rest || !airGap) {
      activeBridgeCount = 0;
      bridgeMesh.visible = false;
      return 0;
    }

    const minGap = modelHeight * 0.008;
    // 高黏度液体（黏液/蜂蜜/乳液）允许拉出更长的液丝桥
    const viscFactor = Math.max(0.8, Math.min(2.6, (liquidSolver.config?.viscosity ?? 2.0) * 0.45));
    const maxGap = modelHeight * 0.065 * viscFactor;
    const startV = grabState.startVertex ?? 0;
    const endV = Math.min(garment.vertexCount, startV + (grabState.count ?? garment.vertexCount));
    const stride = Math.max(1, Math.floor((endV - startV) / 96));

    let segs = 0;
    for (let i = startV; i < endV && segs < MAX_BRIDGE_SEGMENTS; i += stride) {
      const gap = airGap[i];
      if (gap < minGap || gap > maxGap) continue;
      const o = i * 3;
      const bo = segs * 6;
      bridgePositions[bo] = rest[o];
      bridgePositions[bo + 1] = rest[o + 1];
      bridgePositions[bo + 2] = rest[o + 2];
      bridgePositions[bo + 3] = pos[o];
      bridgePositions[bo + 4] = pos[o + 1];
      bridgePositions[bo + 5] = pos[o + 2];
      segs++;
    }

    activeBridgeCount = segs;
    if (segs === 0) {
      bridgeMesh.visible = false;
      return 0;
    }

    bridgeMat.color.set(liquidSolver.config?.color || '#dff4ff');
    bridgeMat.opacity = Math.max(0.35, Math.min(0.85, (liquidSolver.config?.opacity ?? 0.35) * 0.75 + 0.3));
    bridgeGeo.setDrawRange(0, segs * 2);
    bridgePosAttr.needsUpdate = true;
    bridgeMesh.visible = true;
    return segs;
  }

  function clear() {
    particles.length = 0;
    activeBridgeCount = 0;
    sprayMesh.visible = false;
    sprayMesh.count = 0;
    bridgeMesh.visible = false;
  }

  function dispose() {
    clear();
    group.removeFromParent?.();
    sprayGeo.dispose();
    sprayMat.dispose();
    bridgeGeo.dispose();
    bridgeMat.dispose();
  }

  return {
    group,
    sprayMesh,
    bridgeMesh,
    emitSpray,
    step,
    updateBridges,
    clear,
    getParticleCount: () => particles.length,
    getBridgeCount: () => activeBridgeCount,
    dispose,
  };
}
