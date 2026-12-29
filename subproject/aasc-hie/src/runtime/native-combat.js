import { readFile } from 'node:fs/promises';
import { InputActionMapper } from '../execution/input-action-mapper.js';
import { CombatExecutor } from '../execution/combat-executor.js';
import { isReadOnly } from '../execution/input-guard.js';
import { CombatRuntime } from './combat-runtime.js';

// 使用稳定标识到内置资源的映射。上层目标不得以路径替换战斗策略、输入映射或识别区域。
const profiles = new Map([
  ['endfield-pc-combat', { gameId: 'endfield', platform: 'windows-vd', file: 'endfield/pc.profile.json' }],
  ['dna-pc-periodic-combat', { gameId: 'dna', platform: 'windows-vd', file: 'dna/pc-periodic.profile.json' }],
  ['blue-star-cloud-android-combat', { gameId: 'blue-star', platform: 'android-adb', file: 'blue-star/cloud-android.profile.json' }],
  ['yihuan-cloud-android-combat', { gameId: 'yihuan', platform: 'android-adb', file: 'yihuan/cloud-android.profile.json' }],
]);

// 日常宿主只自动装配已明确绑定的 PC 配置。手机配置仍供独立的原生战斗调用方使用。
export const pcCombatId = 'endfield-pc-combat';

export async function loadNativeCombatProfile(id) {
  const source = profiles.get(id);
  if (!source) throw new Error('unknown-combat-profile');
  const url = new URL('../../data/combat/' + source.file, import.meta.url);
  const profile = JSON.parse(await readFile(url, 'utf8'));
  if (profile.schemaVersion !== 1 || profile.id !== id || profile.gameId !== source.gameId
    || profile.platform !== source.platform || !profile.sensors || !profile.inputProfile || !profile.strategy) {
    throw new Error('invalid-combat-profile');
  }
  return profile;
}

/** 保留宿主原先注入独立战斗配置或嵌入 combat 的方式，绝不将普通领奖配置当成战斗参数。 */
export async function resolveNativeCombatProfile(profile) {
  if (profile.cloudUrl) return null;
  if (profile.combatProfileId !== undefined) {
    if (profile.id !== 'endfield-pc-daily' || profile.combatProfileId !== pcCombatId
      || profile.gameId !== 'endfield' || profile.platform !== 'windows-vd' || profile.packageName) return null;
    return loadNativeCombatProfile(profile.combatProfileId);
  }
  const combat = profile.combat ?? (profile.rewardModules ? null : profile);
  if (!combat || combat.cloudUrl) return null;
  if (profile.gameId && combat.gameId && profile.gameId !== combat.gameId) return null;
  if (profile.platform && combat.platform && profile.platform !== combat.platform) return null;
  return combat;
}

/** 每场新建映射器、限频状态和策略实例，画面管线与设备连接由宿主复用。 */
export function createNativeCombatRuntime(profile, options = {}) {
  const { remote, adb, vision, traceRecorder, sensor, now, sleep } = options;
  if (Boolean(remote) === Boolean(adb)) throw new Error('one-combat-input-adapter-required');
  const platform = remote ? 'windows-vd' : 'android-adb';
  if (profile?.platform !== platform || profile.cloudUrl || !profile.inputProfile || !profile.sensors) {
    throw new Error('combat-platform-mismatch');
  }
  const dryRun = isReadOnly() || options.dryRun !== false;
  // 终末地依赖结算区文字区分成功和失败。没有识别能力时，只允许观察和规划。
  if (!dryRun && profile.id === pcCombatId && !sensor
    && (!vision?.ocrClient || typeof vision.readRoiOcr !== 'function')) {
    throw new Error('combat-settlement-ocr-required');
  }
  const mapper = new InputActionMapper({
    transportKind: platform, transport: remote ?? adb, inputProfile: profile.inputProfile,
  });
  const executor = new CombatExecutor({
    mapper, now, dryRun,
    retargetSettleMs: profile.retargetSettleMs, minActionIntervalMs: profile.minActionIntervalMs,
  });
  return new CombatRuntime({
    vision, executor, sensor, now, sleep, traceRecorder, registry: options.combatRegistry,
    boundProfile: profile,
  });
}
