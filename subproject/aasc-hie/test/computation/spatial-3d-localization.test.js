import test from 'node:test';
import assert from 'node:assert/strict';
import { Localizer } from '../../src/computation/navigation/localizer.js';
import { Spatial3dNavigator } from '../../src/computation/navigation/map-navigator.js';
import { NavMeshBuilder } from '../../src/computation/navigation/navmesh-builder.js';

test('Localizer 支持多地标加权定位、yaw 融合与卡墙检测', () => {
  const localizer = new Localizer({ stuckFrameLimit: 2, stuckEpsilon: 0.5 });
  const map = {
    landmarks: [
      { id: 'a', position: { x: 10, z: 0 } },
      { id: 'b', position: { x: 20, z: 10 } },
    ],
  };

  const r1 = localizer.update({
    yaw: 0.5,
    moving: true,
    landmarks: [
      { id: 'a', confidence: 1.0, offset: { x: 2, z: 0 } }, // est: (8, 0)
      { id: 'b', confidence: 1.0, offset: { x: 12, z: 10 } }, // est: (8, 0)
    ],
  }, map);
  assert.equal(r1.available, true);
  assert.equal(r1.method, 'multi-landmark');
  assert.equal(r1.position.x, 8);
  assert.equal(r1.position.z, 0);
  assert.equal(r1.yaw, 0.5);
  assert.equal(r1.stuck, false);

  // 连续两帧移动中几乎无位移 → 触发 stuck
  const r2 = localizer.update({ position: { x: 8.1, z: 0.1 }, moving: true }, map);
  assert.equal(r2.stuck, false);
  const r3 = localizer.update({ position: { x: 8.2, z: 0.1 }, moving: true }, map);
  assert.equal(r3.stuck, true);
  assert.equal(r3.stuckFrames, 2);
});

test('Spatial3dNavigator 支持 3D 相机转视角、yaw 相对摇杆、高度跳跃与局部避障', () => {
  const navmesh = new NavMeshBuilder({ spaceModel: 'spatial-3d', cellSize: 10 }).build({
    mapId: 'demo-3d',
    observations: [
      { region: 'walkable', bounds: { min: { x: 0, z: 0, y: 0 }, max: { x: 10, z: 10, y: 10 } } },
      { region: 'walkable', bounds: { min: { x: 10, z: 0, y: 0 }, max: { x: 20, z: 10, y: 10 } } },
    ],
  });
  const nav = new Spatial3dNavigator({ map: navmesh });
  const plan = nav.plan({ self: { position: { x: 2, z: 5, y: 0 } }, confidence: 0.9 }, { id: 'g1', target: { x: 18, z: 5, y: 2 } });
  assert.equal(plan.status, 'complete');

  // 1. 朝向偏差大（当前 yaw=0 朝 +Z，目标在 +X 约 +90°）→ 先右滑转视角
  const turn = nav.generateInstruction({ self: { position: { x: 2, z: 5, y: 0 }, yaw: 0 }, confidence: 0.9 }, plan);
  assert.equal(turn.action, 'camera-turn');
  assert.equal(turn.control, 'right-drag');
  assert.equal(turn.direction, 'right');

  // 2. 朝向基本对齐（yaw = Math.PI/2 朝 +X）→ 输出相对左摇杆向量 + 高度差触发 jump
  const move = nav.generateInstruction({ self: { position: { x: 2, z: 5, y: 0 }, yaw: Math.PI / 2 }, confidence: 0.9 }, plan);
  assert.equal(move.action, 'move');
  assert.equal(move.control, 'left-joystick');
  assert.ok(move.vector.z > 0); // 相机坐标系前方为正 Z

  // 3. 卡墙或前方障碍阻断 → 输出局部避障指令
  const avoid = nav.generateInstruction({
    self: { position: { x: 2, z: 5, y: 0 }, yaw: Math.PI / 2 },
    terrain: { sectors: { center: { blocked: true } }, preferredTurn: 'left' },
  }, plan);
  assert.equal(avoid.action, 'avoid');
  assert.equal(avoid.preferredTurn, 'left');
  assert.equal(avoid.reason, 'avoid-obstacle');
});
