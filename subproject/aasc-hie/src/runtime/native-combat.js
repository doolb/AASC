import { WuwaSensor } from '../recognition/wuwa-sensor.js';
import { readFile } from 'node:fs/promises';
import { InputActionMapper } from '../execution/input-action-mapper.js';
import { CombatExecutor } from '../execution/combat-executor.js';
import { isReadOnly } from '../execution/input-guard.js';
import { CombatRuntime } from './combat-runtime.js';

// 使用稳定标识到内置资源的映射。上层目标不得以路径替换战斗策略、输入映射或识别区域。
const profiles = new Map([
  ['wuwa-pc-combat', {
    gameId: 'wuwa', platform: 'windows-vd', file: 'wuwa/pc.profile.json', dailyId: 'wuwa-pc-daily',
  }],
  ['endfield-pc-combat', {
    gameId: 'endfield', platform: 'windows-vd', file: 'endfield/pc.profile.json', dailyId: 'endfield-pc-daily',
  }],
  ['dna-pc-periodic-combat', { gameId: 'dna', platform: 'windows-vd', file: 'dna/pc-periodic.profile.json' }],
  ['blue-star-cloud-android-combat', {
    gameId: 'blue-star', platform: 'android-adb', file: 'blue-star/cloud-android.profile.json',
    dailyId: 'cloud-blue-star-daily', packageName: 'com.manjuu.promilia.cloud',
  }],
  ['yihuan-cloud-android-combat', {
    gameId: 'yihuan', platform: 'android-adb', file: 'yihuan/cloud-android.profile.json',
    dailyId: 'cloud-yihuan-daily', packageName: 'com.pwrd.cloud.yh.laohu',
  }],
]);
const dailyBindings = new Map(Array.from(profiles, ([id, source]) => [source.dailyId, id]).filter(([id]) => id));

// 只有已适配默认策略的 PC 游戏可以在未指定脚本时自动绑定。
export const pcCombatId = 'endfield-pc-combat';
export const defaultPcCombat = id => id === pcCombatId || id === 'wuwa-pc-combat';

export async function loadNativeCombatProfile(id) {
  const source = profiles.get(id);
  if (!source) throw new Error('unknown-combat-profile');
  const url = new URL('../../data/combat/' + source.file, import.meta.url);
  const profile = JSON.parse(await readFile(url, 'utf8'));
  if (profile.schemaVersion !== 1 || profile.id !== id || profile.gameId !== source.gameId
    || profile.platform !== source.platform || profile.packageName !== source.packageName
    || !profile.sensors || !profile.inputProfile || !profile.strategy || !profile.scriptFormat) {
    throw new Error('invalid-combat-profile');
  }
  return profile;
}

/** 手机战斗沿用当天日常的身份、入口与脱敏要求。二重螺旋 PC 不能映射到三星浏览器。 */
export async function resolveCombatHostProfile(registry, goal) {
  const source = profiles.get(goal.profileId);
  if (!source || (!defaultPcCombat(goal.profileId) && goal.combatScript === undefined)) return registry.resolve(goal);
  if (source.dailyId) {
    const daily = registry.resolve({ ...goal, profileId: source.dailyId });
    if (defaultPcCombat(goal.profileId) && daily.combatProfileId !== goal.profileId) throw new Error('combat-profile-required');
    return daily;
  }
  if ((goal.gameId !== undefined && goal.gameId !== source.gameId)
    || (goal.platform !== undefined && goal.platform !== source.platform)
    || goal.packageName !== undefined || goal.navigationPackage !== undefined) throw new Error('profile-selector-conflict');
  return loadNativeCombatProfile(goal.profileId);
}

/** 只对显式脚本启用额外绑定，普通日常、旧式注入与嵌入 combat 的行为保持不变。 */
export async function resolveNativeCombatProfile(profile, scripted = false) {
  if (profile.cloudUrl) return null;
  if (scripted) {
    const id = dailyBindings.get(profile.id) ?? profile.id;
    const source = profiles.get(id);
    if (!source || source.gameId !== profile.gameId || source.platform !== profile.platform
      || source.packageName !== profile.packageName) return null;
    if (profile.combatProfileId !== undefined && profile.combatProfileId !== id) return null;
    return loadNativeCombatProfile(id);
  }
  if (profile.combatProfileId !== undefined) {
    const source = profiles.get(profile.combatProfileId);
    if (!defaultPcCombat(profile.combatProfileId) || profile.id !== source.dailyId
      || profile.gameId !== source.gameId || profile.platform !== 'windows-vd' || profile.packageName) return null;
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
  const binding = profiles.get(profile?.id);
  if (binding && (profile.gameId !== binding.gameId || platform !== binding.platform
    || profile.packageName !== binding.packageName)) throw new Error('combat-platform-mismatch');
  if (profile?.platform !== platform || profile.cloudUrl || !profile.inputProfile || !profile.sensors) {
    throw new Error('combat-platform-mismatch');
  }
  const dryRun = isReadOnly() || options.dryRun !== false;
  // 真实脚本依赖结算文字区分成功与失败。没有识别能力时，只允许观察和规划。
  if (!dryRun && (defaultPcCombat(profile.id) || options.scripted) && !sensor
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
    vision, executor, sensor: sensor ?? (profile.gameId === 'wuwa' ? new WuwaSensor(vision) : undefined), now, sleep, traceRecorder, registry: options.combatRegistry,
    boundProfile: profile, foregroundPackage: adb?.foregroundPackage ? () => adb.foregroundPackage() : undefined,
  });
}
