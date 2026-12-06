'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const readline = require('node:readline');

const { DesktopVisionExecutor, LOCAL_VISION_GPU_ID } = require('../src/apps/server/modules/vision/desktop-vision-executor');

function createFakeWorkerSpawn(handler) {
    return () => {
        const child = new EventEmitter();
        child.stdin = new PassThrough();
        child.stdout = new PassThrough();
        child.stderr = new PassThrough();
        child.kill = () => { child.emit('exit', 0, 'SIGKILL'); };
        const rl = readline.createInterface({ input: child.stdin });
        let inited = false;
        rl.on('line', (line) => {
            const msg = JSON.parse(line);
            if (!inited) {
                inited = true;
                child.stdout.write(`${JSON.stringify({ type: 'ready', backend: 'onnx-vulkan', device: 'Intel(R) HD Graphics 610' })}\n`);
                return;
            }
            const reply = handler(msg);
            child.stdout.write(`${JSON.stringify(reply)}\n`);
        });
        return child;
    };
}

test('DesktopVisionExecutor 校验模型、写入并清理临时图片、透传检测结果', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aasc-vision-test-'));
    const yoloDir = path.join(tmp, 'yolo11');
    fs.mkdirSync(yoloDir, { recursive: true });
    fs.writeFileSync(path.join(yoloDir, 'yolo11n.onnx'), Buffer.from('fake-onnx'));

    let seenPath = null;
    let seenBytes = 0;
    const executor = new DesktopVisionExecutor({
        yoloDir,
        rapidocrDir: path.join(tmp, 'rapidocr'),
        temporaryRoot: path.join(tmp, 'tmp'),
        executable: 'fake-worker',
        spawnProcess: createFakeWorkerSpawn((msg) => {
            seenPath = msg.imagePath;
            seenBytes = fs.statSync(msg.imagePath).size;
            return {
                type: 'result',
                id: msg.id,
                data: {
                    success: true,
                    kind: 'yolo11n',
                    model: msg.model,
                    elapsedMs: 350,
                    detections: [{ classId: 0, className: 'person', confidence: 0.91, left: 10, top: 20, right: 100, bottom: 200 }]
                }
            };
        })
    });

    try {
        assert.equal(executor.supports('yolo', 'yolo11n'), true);
        assert.equal(executor.supports('yolo', 'yolo11x'), false);
        assert.equal(executor.supports('ocr'), false);

        const imgBase64 = Buffer.from('fake-image-payload').toString('base64');
        const res = await executor.execute({ kind: 'yolo', imageBase64: `data:image/jpeg;base64,${imgBase64}`, modelId: 'yolo11n', requestId: 'req-1' });
        assert.equal(res.success, true);
        assert.equal(res.affinityStatus, LOCAL_VISION_GPU_ID);
        assert.equal(res.requestId, 'req-1');
        assert.equal(res.detections.length, 1);
        assert.equal(res.detections[0].className, 'person');
        assert.equal(seenBytes, 18);
        assert.equal(fs.existsSync(seenPath), false, '请求结束后必须清理临时图片');
    } finally {
        executor.destroy();
        fs.rmSync(tmp, { recursive: true, force: true });
    }
});
