import { CombatSensor } from './combat-sensor.js';
import { readArea } from '../runtime/daily-vision.js';

// 三人队伍的右侧只显示两位后台角色的数字键。无法唯一反推当前槽位时，禁止仅凭红色矩形出手。
export class WuwaSensor extends CombatSensor {
  async observe(packet, profile) {
    const obs = await super.observe(packet, profile);
    if (obs.settlement.matched || !obs.enemyPresent) return obs;
    if (!this.vision.ocrClient) throw new Error('wuwa-team-ocr-required');
    // 取 OCR 客户端允许的最小非零短边，避免小区域在请求发送前被参数校验拦截。
    const team = await readArea(this.vision, packet, profile.sensors.teamRoi, 256);
    const keys = (team.boxes ?? []).map(box => box.text.trim()).filter(key => /^[123]$/.test(key));
    if (keys.length !== 2 || keys[0] === keys[1]) return { ...obs, enemyPresent: false };
    const currentSlot = 5 - Number(keys[0]) - Number(keys[1]);
    const ready = this.detectReadyGlow(packet, profile.sensors.liberation);
    return { ...obs, currentSlot, hudVisible: true, ultsReady: [0, 1, 2].map(i => i === currentSlot && ready) };
  }
}
