import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const builtins = fileURLToPath(new URL('../../data/profiles/', import.meta.url));
const idPattern = /^[a-z][a-z0-9_-]*$/;
const unit = (value) => Number.isFinite(value) && value >= 0 && value <= 1;
const isRect = (value) => Array.isArray(value) && value.length === 4 && value.every(unit)
  && value[2] > value[0] && value[3] > value[1];

function validateFields(value, path) {
  if (!value || typeof value !== 'object') return;
  for (const [field, child] of Object.entries(value)) {
    const location = path + '.' + field;
    if (/roi$/i.test(field) && !isRect(child)) throw new Error('invalid-roi:' + location);
    if (/point$/i.test(field) && (!unit(child?.x) || !unit(child?.y) || child.normalized !== true)) {
      throw new Error('invalid-point:' + location);
    }
    if (/patterns?$/i.test(field)) {
      for (const pattern of [child].flat()) {
        if (typeof pattern !== 'string' || !pattern.trim() || new RegExp(pattern).test('')) {
          throw new Error('invalid-pattern:' + location);
        }
      }
    }
    if (/rois$/i.test(field) && (!Array.isArray(child) || child.some((rect) => !isRect(rect)))) {
      throw new Error('invalid-rois:' + location);
    }
    validateFields(child, location);
  }
}

export function validateDailyProfile(profile) {
  const { id, gameId, platform, packageName } = profile;
  if (![id, gameId].every((key) => typeof key === 'string' && idPattern.test(key))
    || !['windows-vd', 'android-adb'].includes(platform) || profile.schemaVersion !== 1) {
    throw new Error('invalid-profile:' + id);
  }
  if (platform === 'android-adb' && !/^[\w]+(?:\.[\w]+)+$/.test(packageName ?? '')) {
    throw new Error('missing-client:' + id);
  }
  if (gameId === 'blue-star' && packageName !== 'com.manjuu.promilia.cloud') throw new Error('unofficial-blue-star-client');
  if (!Number.isInteger(profile.utcOffsetMinutes) || Math.abs(profile.utcOffsetMinutes) > 14 * 60
    || !Number.isInteger(profile.resetHour ?? 0) || profile.resetHour < 0 || profile.resetHour >= 24) {
    throw new Error('invalid-profile-time:' + id);
  }
  if (profile.screenshotExport?.strict !== true || !profile.screenshotExport.profiles?.length) {
    throw new Error('missing-redaction:' + id);
  }
  const scenes = Object.values(profile.screenshotExport.sceneRegions ?? {}).map((regions) => ({ regions }));
  const sizes = new Set();
  for (const mask of profile.screenshotExport.profiles) {
    const size = mask.resolutionAgnostic === true ? 'any' : mask.width + 'x' + mask.height;
    if (sizes.has(size)) throw new Error('ambiguous-mask:' + id);
    sizes.add(size);
  }
  for (const spec of [...profile.screenshotExport.profiles, ...scenes]) {
    if (!spec.regions?.length) throw new Error('missing-mask:' + id);
    for (const r of spec.regions) {
      const w = r.normalized ? 1 : spec.width;
      const h = r.normalized ? 1 : spec.height;
      if (![r.x, r.y, r.width, r.height, w, h].every(Number.isFinite) || r.x < 0 || r.y < 0
        || r.width <= 0 || r.height <= 0 || r.x + r.width > w || r.y + r.height > h) throw new Error('invalid-mask:' + id);
    }
  }
  if (!profile.session?.requireExplicitReady || !profile.session.readyPatterns?.length) throw new Error('missing-ready-state:' + id);
  if (profile.shutdown?.mode === 'cloud-exit' && (!profile.shutdown.steps?.length
    || !profile.shutdown.balancePattern || !profile.shutdown.verifyPatterns?.length)) throw new Error('invalid-cloud-exit:' + id);
  if (profile.cloudUrl && profile.shutdown.afterExit !== 'preserve') throw new Error('unsafe-browser-exit');
  if (platform === 'windows-vd' && (packageName || profile.shutdown?.mode !== 'none')) throw new Error('unsafe-pc-exit');
  if (profile.combatProfileId !== undefined && (!['endfield', 'wuwa'].includes(gameId)
    || platform !== 'windows-vd' || id !== gameId + '-pc-daily' || profile.combatProfileId !== gameId + '-pc-combat')) {
    throw new Error('invalid-daily-combat-binding:' + id);
  }
  if (platform === 'android-adb' && gameId === 'netease-cloud-ad' && profile.shutdown?.mode !== 'keep-client') {
    throw new Error('unsafe-ad-exit');
  }
  if (platform === 'android-adb' && gameId !== 'netease-cloud-ad' && (profile.shutdown?.mode !== 'cloud-exit'
    || profile.shutdown.afterExit !== (profile.cloudUrl ? 'preserve' : 'adb-force-stop'))) throw new Error('unsafe-cloud-exit');
  for (const section of Object.values(profile.rewardModules ?? {})) {
    if (!section.pagePatterns?.length || !section.claimPatterns?.length) throw new Error('unsafe-reward-section');
    for (const gift of section.glowTargets ?? []) {
      if (!gift.color?.hsv || !gift.claimedColor?.hsv || !unit(gift.minRatio) || !unit(gift.claimedMinRatio)
        || !Number.isSafeInteger(gift.activity)) throw new Error('unsafe-gift-rule');
    }
  }
  validateFields(profile, id);
  for (const [op, item] of Object.entries(profile.increments ?? {})) {
    if (item.quantitySource === 'remaining' && (op !== 'mia_kitchen' || !Array.isArray(item.refillHours)
      || item.refillHours.some((hour) => !Number.isInteger(hour) || hour < 0 || hour >= 24)
      || new Set(item.refillHours).size !== item.refillHours.length)) throw new Error('invalid-refill-hours:' + id);
    const hasButton = item.locateConfirm ? item.confirmRoi : item.confirmPoint;
    if (!hasButton || !item.panelPatterns?.length || !item.confirmPatterns?.length || !item.cost?.materialPattern
      || !item.previewValueRoi || !item.costRoi || !item.resultVerifyRoi
      || !Number.isSafeInteger(item.exactDelta) || item.exactDelta < 1
      || !['count', 'level', 'hours'].includes(item.valueMode)
      || (item.valueMode === 'level' && item.exactDelta !== 1)) throw new Error('invalid-increment:' + id + '/' + op);
  }
  for (const link of [...Object.values(profile.details ?? {}), ...Object.values(profile.equippedTransitions ?? {})]) {
    if (link.incrementOperation && !Object.hasOwn(profile.increments ?? {}, link.incrementOperation)) {
      throw new Error('unknown-increment:' + link.incrementOperation);
    }
  }
  return profile;
}

/** 不按文件排序猜测平台。无法唯一匹配时返回明确错误，调用者可补充 profileId。 */
export class ProfileRegistry {
  constructor(profiles = []) {
    this.entries = new Map();
    for (const profile of profiles) this.register(profile);
  }

  static async load(root = builtins) {
    const registry = new ProfileRegistry();
    const files = (await readdir(root)).filter((name) => name.endsWith('.profile.json')).sort();
    for (const file of files) {
      const profile = JSON.parse(await readFile(join(root, file), 'utf8'));
      if (file !== profile.id + '.profile.json') throw new Error('profile-name-mismatch:' + file);
      registry.register(validateDailyProfile(profile));
    }
    if (!registry.entries.size) throw new Error('empty-profile-directory');
    return registry;
  }

  register(profile) {
    if (!profile.id || this.entries.has(profile.id)) throw new Error('duplicate-or-missing-profile:' + profile.id);
    this.entries.set(profile.id, profile);
    return this;
  }

  list() { return Array.from(this.entries.values()); }

  resolve({ profileId, gameId, platform, packageName, navigationPackage } = {}) {
    const keys = Object.entries({ id: profileId, gameId, platform, packageName, navigationPackage })
      .filter(([, value]) => value !== undefined);
    const matches = this.list().filter((p) => keys.length && keys.every(([field, value]) => p[field] === value));
    if (!matches.length) throw new Error('game-profile-not-found');
    if (matches.length !== 1) throw new Error('ambiguous-game-profile');
    return matches[0];
  }
}
