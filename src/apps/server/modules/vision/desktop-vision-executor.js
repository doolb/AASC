'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { DesktopGpuClient } = require('../../../../external/gpu/desktop-gpu-client');

const LOCAL_VISION_GPU_ID = 'server-gpu';
const YOLO_MODELS = ['yolo11n', 'yolo11s', 'yolo11m', 'yolo11l', 'yolo11x'];

// 服务端本机自研 ONNX-Vulkan 视觉执行器（管理常驻 aasc-vision-worker 进程与临时图片清理）
class DesktopVisionExecutor {
    constructor({
        yoloDir,
        rapidocrDir,
        temporaryRoot,
        executable,
        spawnProcess,
        timeoutMs = 60000,
        ocrEnabled = true
    } = {}) {
        const dataRoot = process.env.AASC_DATA_ROOT || process.env.AASC_ROOT || path.resolve(__dirname, '../../../..');
        this.yoloDir = yoloDir || path.join(dataRoot, 'res/models/yolo11');
        this.rapidocrDir = rapidocrDir || path.join(dataRoot, 'res/models/rapidocr');
        this.temporaryRoot = temporaryRoot || path.join(dataRoot, 'tmp/desktop-vision');
        this.ocrEnabled = ocrEnabled === true;
        this.client = new DesktopGpuClient({
            kind: 'vision',
            init: { yoloDir: this.yoloDir, rapidocrDir: this.rapidocrDir },
            executable,
            spawnProcess,
            timeoutMs
        });
    }

    hasYoloModel(modelId) {
        if (!YOLO_MODELS.includes(modelId)) return false;
        return fs.existsSync(path.join(this.yoloDir, `${modelId}.onnx`));
    }

    hasOcrModels() {
        if (!this.ocrEnabled) return false;
        return ['PP-OCRv6_det_small.onnx', 'ch_ppocr_mobile_v2.0_cls_mobile.onnx', 'PP-OCRv6_rec_small.onnx', 'ppocrv6_dict.txt']
            .every((name) => fs.existsSync(path.join(this.rapidocrDir, name)));
    }

    availableYoloModels() {
        return YOLO_MODELS.filter((id) => this.hasYoloModel(id));
    }

    supports(kind, modelId = 'yolo11n') {
        if (this.client.destroyed) return false;
        if (kind === 'yolo') return this.hasYoloModel(modelId);
        if (kind === 'ocr') return this.hasOcrModels();
        return false;
    }

    status() {
        const snap = this.client.snapshot();
        const yoloModels = this.availableYoloModels();
        const ocrAvailable = this.hasOcrModels();
        return {
            id: LOCAL_VISION_GPU_ID,
            ready: snap.ready,
            backend: snap.backend || 'onnx-vulkan',
            device: snap.device,
            error: snap.error,
            yolo11nAvailable: yoloModels.includes('yolo11n'),
            yoloModels,
            ocrAvailable
        };
    }

    async start() {
        return this.client.start();
    }

    async execute({ kind, imageBase64, modelId = 'yolo11n', shortSide = 0, requestId = '' }) {
        if (!this.supports(kind, modelId)) {
            throw new Error(`本机 server-gpu 不支持 ${kind}${kind === 'yolo' ? `(${modelId})` : ''}`);
        }
        const raw = typeof imageBase64 === 'string' ? imageBase64.replace(/^data:[^;]+;base64,/iu, '').trim() : '';
        if (!raw) throw new Error('视觉推理图片数据为空');
        const bytes = Buffer.from(raw, 'base64');
        if (!bytes.length || bytes.length > 25 * 1024 * 1024) throw new Error('视觉推理图片大小无效');

        await fs.promises.mkdir(this.temporaryRoot, { recursive: true });
        const dir = await fs.promises.mkdtemp(path.join(this.temporaryRoot, 'vision-'));
        const imagePath = path.join(dir, 'input.img');
        try {
            await fs.promises.writeFile(imagePath, bytes);
            await this.client.start();
            const payload = kind === 'yolo'
                ? { type: 'yolo', imagePath, model: modelId }
                : { type: 'ocr', imagePath, shortSide };
            const response = await this.client.request(payload);
            const data = response?.data && typeof response.data === 'object' ? response.data : {};
            return {
                ...data,
                requestId: requestId || data.requestId || '',
                affinityStatus: LOCAL_VISION_GPU_ID
            };
        } finally {
            await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => {});
        }
    }

    destroy() {
        this.client.destroy();
    }
}

module.exports = { DesktopVisionExecutor, LOCAL_VISION_GPU_ID };
