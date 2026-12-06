import test from 'node:test';
import assert from 'node:assert/strict';
import { VisionApiYoloBackend, TerrainObserver, YoloDetector } from '../../src/recognition/index.js';

test('VisionApiYoloBackend 调用 /api/vision/yolo 并规范化检测框', async () => {
  let seenUrl = '';
  let seenBody = null;
  const backend = new VisionApiYoloBackend({
    baseUrl: 'https://127.0.0.1:8081',
    displayId: 'server-gpu',
    request: async (url, body) => {
      seenUrl = url;
      seenBody = JSON.parse(body);
      return {
        statusCode: 200,
        body: JSON.stringify({
          status: 'success',
          detections: [
            { classId: 0, className: 'person', confidence: 0.92, left: 100, top: 200, right: 300, bottom: 500 },
          ],
        }),
      };
    },
  });

  const detector = new YoloDetector({
    models: [{ id: 'yolo11n', backend: backend.id, modelPath: 'remote:yolo11n', labels: ['person'], inputWidth: 640, inputHeight: 640 }],
    backends: [backend],
  });

  const dets = await detector.detect(Buffer.from('fake-png'), 'yolo11n', { confidenceThreshold: 0.3 });
  assert.equal(seenUrl, 'https://127.0.0.1:8081/api/vision/yolo');
  assert.equal(seenBody.model, 'yolo11n');
  assert.equal(seenBody.displayId, 'server-gpu');
  assert.equal(seenBody.confidence, 0.3);
  assert.equal(dets.length, 1);
  assert.equal(dets[0].label, 'person');
  assert.deepEqual(dets[0].bbox, [100, 200, 200, 300]);
  assert.deepEqual(dets[0].center, [200, 350]);
});

test('VisionApiYoloBackend 明确上报服务端错误与非法 JSON', async () => {
  const errBackend = new VisionApiYoloBackend({
    request: async () => ({ statusCode: 503, body: JSON.stringify({ status: 'error', message: 'GPU 不可用' }) }),
  });
  await assert.rejects(() => errBackend.detect(Buffer.from('x')), /GPU 不可用/);
});

test('TerrainObserver 融合 YOLO 障碍与可选深度图悬崖信号并输出建议转向与世界障碍', () => {
  const observer = new TerrainObserver();
  const res = observer.observe({
    imageWidth: 900,
    imageHeight: 1000,
    position: { x: 10, z: 20, y: 0 },
    yaw: 0,
    detections: [
      { label: 'rock', confidence: 0.9, bbox: [380, 500, 140, 360] }, // center, bottom=860 -> blocked
      { label: 'tree', confidence: 0.8, bbox: [680, 550, 120, 300] }, // right, bottom=850 -> blocked
    ],
    depthMap: {
      available: true,
      sectors: {
        left: { clearance: 0.9, cliff: false },
        center: { clearance: 0.2, cliff: true, minDepth: 1.5 },
      },
    },
  });
  assert.equal(res.sectors.center.blocked, true);
  assert.equal(res.sectors.center.cliff, true);
  assert.equal(res.sectors.right.blocked, true);
  assert.equal(res.sectors.left.blocked, false);
  assert.equal(res.preferredTurn, 'left');
  assert.equal(res.obstacles.length, 2);
  assert.equal(res.obstacles[0].region, 'obstacle');
});
