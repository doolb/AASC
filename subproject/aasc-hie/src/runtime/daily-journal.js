import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { ProgressStore } from '../computation/progress-store.js';

const digest = (fields) => createHash('sha256').update(JSON.stringify(fields)).digest('hex');
const clock = new ProgressStore();

// 宿主先从设备确认证据，再注入当次核对结果。游戏日用于防重，自然日用于检查当天现场。
export function checkDailyContext(profile, context, at = Date.now()) {
  const utcOffsetMinutes = profile.utcOffsetMinutes ?? 480;
  const period = { period: 'daily', utcOffsetMinutes };
  const today = clock.periodKey(period, at);
  if (context?.date !== today) return 'device-date-unverified';
  if (typeof context.account !== 'string' || !context.account.trim() || context.accountVerified !== true) return 'account-unverified';
  if (profile.packageName && context.packageName !== profile.packageName) return 'foreground-package-mismatch';
  if (context.gameId !== profile.gameId || context.stateVerified !== true) return 'game-state-unverified';
  if (profile.packageName && (!Number.isFinite(context.remainingMinutes) || context.remainingMinutes < 0)) {
    return 'cloud-time-unverified';
  }
  return null;
}

async function writeExclusive(path, value) {
  // 在向驱动发送动作前确保持久化成功。即使崩溃留下空文件也按未知提交处理。
  const file = await open(path, 'wx', 0o600);
  try {
    await file.writeFile(JSON.stringify(value) + '\n');
    await file.sync();
  } finally {
    await file.close();
  }
}

export class DailyJournal {
  constructor({ root, now = Date.now } = {}) {
    if (!root) throw new Error('journal-directory-required');
    this.root = resolve(root);
    this.now = now;
  }

  ticket(profile, context, operation, target) {
    const now = this.now();
    const error = checkDailyContext(profile, context, now);
    if (error) throw new Error(error);
    if (!operation || !target) throw new Error('journal-target-missing');
    const day = clock.periodKey({
      period: 'daily', utcOffsetMinutes: profile.utcOffsetMinutes ?? 480, resetHour: profile.resetHour ?? 0,
    }, now);
    // PC 与手机登录同一游戏账号时共用占位。目标使用实体与操作名，不使用随时会改变的等级。
    const key = digest([day, profile.gameId, context.account.trim(), operation, target]);
    return { day, key };
  }

  path(ticket) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(ticket.day) || !/^[a-f0-9]{64}$/.test(ticket.key)) {
      throw new Error('invalid-journal-ticket');
    }
    return join(this.root, ticket.day + '-' + ticket.key + '.json');
  }

  async lookup(ticket) {
    try {
      const value = JSON.parse(await readFile(this.path(ticket), 'utf8'));
      return value?.status && value?.before ? value : { status: 'unknown' };
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      if (error instanceof SyntaxError) return { status: 'unknown' };
      throw error;
    }
  }

  /** 米娅每次只提交一次。继续前按顺序读到最后一个已确认结果，未确认位置始终优先复核。 */
  async tastingSlot(base, profile, before, hours) {
    let ticket = base;
    let last;
    for (let i = 0; i < 32; i += 1) {
      const previous = await this.lookup(ticket);
      if (previous?.status === 'completed') {
        last = { ticket, previous };
        ticket = { day: base.day, key: digest([base.key, i + 1]) };
        continue;
      }
      if (previous || !last) return { ticket, previous };
      const remaining = last.previous.before.remaining - 1;
      const offset = profile.utcOffsetMinutes * 60_000;
      const now = this.now() + offset;
      const midnight = Math.floor(now / 86400000) * 86400000;
      // 只允许按计划的补充时点解释余额增加。新次数还要由当前预览重新证明。
      const gained = hours.filter((hour) => {
        const at = midnight + hour * 3600000;
        return at > last.previous.at + offset && at <= now;
      }).length;
      if (before.remaining > 0 && before.remaining >= remaining && before.remaining <= remaining + gained) {
        return { ticket };
      }
      return last;
    }
    throw new Error('tasting-slot-limit');
  }

  async reserve(ticket, before) {
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    const snapshot = {};
    for (const key of ['level', 'levelCap', 'stock', 'remaining', 'queueCount', 'queueCapacity', 'balance', 'amount', 'timer']) {
      if (Number.isSafeInteger(before[key])) snapshot[key] = before[key];
    }
    const value = { status: 'pending', at: this.now(), before: snapshot };
    try {
      await writeExclusive(this.path(ticket), value);
      return value;
    } catch (error) {
      if (error.code === 'EEXIST') return null;
      throw error;
    }
  }

  async finish(ticket, state, status) {
    if (!['completed', 'uncertain'].includes(status)) throw new Error('invalid-commit-state');
    const path = this.path(ticket);
    const temp = path + '.' + randomUUID();
    await writeExclusive(temp, { ...state, status, updated: this.now() });
    await rename(temp, path);
  }
}
