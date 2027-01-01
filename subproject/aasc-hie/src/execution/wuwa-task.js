import { setTimeout as delay } from 'node:timers/promises';
import { isReadOnly } from './input-guard.js';
import { resolveVkCode } from './input-action-mapper.js';
import { locateButton, readArea, unsafeScreen } from '../runtime/daily-vision.js';
import { DailyJournal, checkDailyContext } from '../runtime/daily-journal.js';

export const wuwaKinds = new Set(['wuwa_daily', 'wuwa_stamina', 'wuwa_echo']);
const guide = /索拉指南|活跃度|周期挑战|声骸追踪|强敌讨伐|模拟领域|凝素领域|无音区/;
const danger = /购买|补充结晶波片|使用结晶溶剂|兑换波片|消耗星声|充值|复苏|挑战失败/;
const categories = ['模拟领域', '凝素领域', '无音区', '强敌讨伐', '声骸追踪'];

// 只有唯一数值可以参与扣费核对，不从其它资源、倒计时或多行消耗中猜测。
function amount(text, pattern) {
  const values = [...text.matchAll(pattern)];
  return values.length === 1 ? Number(values[0][1]) : null;
}
const balance = text => amount(text, /(?:结晶波片|剩余波片)\s*[:：]?\s*(\d{1,4})\s*\/\s*240(?!\d)/g);

class Stop extends Error {
  constructor(reason, status = 'blocked') {
    super(reason);
    this.status = status;
  }
}

export class WuwaTask {
  constructor(options, goal, profile, revalidate) {
    const { now = Date.now, sleep = delay, journalDir, journal, vision, remote, driver } = options;
    Object.assign(this, { goal, profile, revalidate, now, sleep, vision, remote, driver });
    this.journal = journal ?? (journalDir && new DailyJournal({ root: journalDir, now }));
    this.plan = { ...goal.constraints };
    this.rounds = 0;
    this.spent = 0;
    this.deadline = now() + 30 * 60_000;
  }

  guard() {
    if (this.goal.signal?.aborted) throw new Stop('aborted-by-signal', 'cancelled');
    if (this.now() >= this.deadline) throw new Stop('wuwa-timeout');
  }

  async authorize(action) {
    this.guard();
    if (isReadOnly()) throw new Stop(action, 'dry-run');
    const context = await this.revalidate();
    const problem = checkDailyContext(this.profile, context, this.now());
    if (problem || context.account !== this.goal.context.account || context.date !== this.goal.context.date) {
      throw new Stop(problem ?? 'session-identity-changed');
    }
    this.guard();
    if (this.now() - this.packet.capturedAt > 5000) throw new Stop('wuwa-stale-decision');
  }

  // 只等待新证据，等待期间不重复点击。所有危险弹窗在页面匹配前拦截。
  async waitFor(matches, reason, attempts = 12) {
    for (let i = 0; i < attempts; i++) {
      this.guard();
      if (this.packet) await this.sleep(450);
      const minCapturedAt = this.now();
      const packet = await this.vision.captureFresh({ minCapturedAt });
      if (packet.anomaly !== 'none' || !Number.isFinite(packet.capturedAt) || packet.capturedAt < minCapturedAt
        || (this.packet && (packet === this.packet || (Number.isSafeInteger(this.packet.frameSeq)
          ? !(packet.frameSeq > this.packet.frameSeq) : packet.capturedAt <= this.packet.capturedAt)))) {
        throw new Stop('wuwa-invalid-frame');
      }
      this.packet = packet;
      this.ocr = await readArea(this.vision, packet, undefined, 960);
      this.guard();
      const text = this.ocr.text;
      if (unsafeScreen.test(text) || danger.test(text)) throw new Stop('wuwa-unsafe-screen');
      if (matches(text)) return text;
    }
    throw new Stop(reason, 'uncertain');
  }

  async click(pattern, action) {
    const point = locateButton(this.packet, this.ocr, { patterns: [pattern] });
    if (!point) throw new Stop('wuwa-button-ambiguous');
    await this.authorize(action);
    await this.driver.tapPoint(point, this.packet);
  }

  async key(key, action, ms = 60) {
    await this.authorize(action);
    await this.remote.tap(resolveVkCode(key), ms);
  }

  async openGuide() {
    const text = await this.waitFor(t => guide.test(t) || /特征码|共鸣者|任务追踪/.test(t), 'wuwa-world-unverified');
    if (guide.test(text)) return text;
    await this.key('f1', 'open-guide');
    return this.waitFor(t => guide.test(t), 'wuwa-guide-missing');
  }

  async claimDaily() {
    let text = await this.openGuide();
    if (!/活跃度\s*\d+/.test(text)) {
      await this.click('^(活跃度|每日活跃)$', 'open-activity');
      text = await this.waitFor(t => /活跃度\s*\d+/.test(t), 'wuwa-activity-missing');
    }
    if (/全部已领取|奖励已领完/.test(text)) return 'already-claimed';
    await this.click('^(一键领取|领取全部)$', 'claim-activity');
    await this.waitFor(t => /活跃度/.test(t) && /全部已领取|奖励已领完/.test(t), 'wuwa-claim-unverified');
    return 'completed';
  }

  async navigate(echo) {
    const { target, category } = this.plan;
    const text = await this.openGuide();
    if (!text.includes(target) || !text.includes(category)) {
      await this.click('^' + category + '$', 'open-category');
      await this.waitFor(t => t.includes(category) && t.includes(target), 'wuwa-target-missing');
    }
    await this.click('^' + target + '$', 'select-target');
    await this.waitFor(t => t.includes(target) && /传送|快速旅行/.test(t), 'wuwa-travel-missing');
    await this.click('^(传送|快速旅行)$', 'travel');
    // 只支持落点已面向目标的短距离路线，距离不收敛时停止，不盲走。
    let previous = Infinity;
    for (let step = 0; step <= 6; step++) {
      const arrival = await this.waitFor(t => t.includes(target) && !/传送|快速旅行/.test(t)
        && (/开始挑战|进入挑战|距离\s*\d+\s*米/.test(t) || (echo && /Lv\.?\s*\d+|等级\s*\d+/i.test(t))),
      'wuwa-arrival-unverified', 40);
      if (/开始挑战|进入挑战/.test(arrival)) {
        await this.click('^(开始挑战|进入挑战)$', 'start-challenge');
        return;
      }
      const distance = amount(arrival, /距离\s*(\d+)\s*米/g);
      if (echo && distance === null) return;
      if (!distance || distance >= previous || step === 6) throw new Stop('wuwa-route-unverified');
      previous = distance;
      await this.key('w', 'approach', Math.min(650, distance * 90));
    }
  }

  claimTicket() {
    return this.journal.ticket(this.profile, this.goal.context, 'wuwa-waveplates', this.plan.target + '/' + this.rounds);
  }

  async claimWaveplates() {
    const { target, cost, budget } = this.plan;
    const text = await this.waitFor(t => t.includes(target) && /领取奖励/.test(t), 'wuwa-reward-missing');
    const before = balance(text);
    const price = amount(text, /消耗\s*[:：]?\s*(\d+)\s*(?:点)?结晶波片/g);
    if (before === null || before < cost || price !== cost || this.spent + cost > budget) {
      throw new Stop('wuwa-cost-unverified');
    }
    // 同账号同日按领取序号占位。未知提交和已完成的轮次均不得自动重放。
    const ticket = this.claimTicket();
    const state = await this.journal.reserve(ticket, { balance: before, amount: cost });
    if (!state) throw new Stop('wuwa-duplicate-claim');
    try {
      await this.click('^领取奖励$', 'claim-waveplates');
      await this.waitFor(t => /获得奖励|领取成功/.test(t) && balance(t) === before - cost, 'wuwa-spend-unverified');
    } catch (error) {
      await this.journal.finish(ticket, state, 'uncertain');
      throw error;
    }
    await this.journal.finish(ticket, state, 'completed');
    this.spent += cost;
  }

  async collectEcho() {
    await this.waitFor(t => /(?:^|\s)F\s*吸收(?:声骸)?(?:\s|$)/i.test(t) && !/领取奖励/.test(t), 'wuwa-echo-missing');
    await this.key('f', 'absorb-echo');
    await this.waitFor(t => /获得声骸|吸收成功|声骸入库/.test(t) && !/F\s*吸收/i.test(t), 'wuwa-echo-unverified');
  }

  async run(battle) {
    const { target, category, rounds = 1, budget = 0, cost } = this.plan;
    const echo = this.goal.kind === 'wuwa_echo';
    const farm = echo || this.goal.kind === 'wuwa_stamina' || budget !== 0;
    const summary = () => ({ rounds: this.rounds, spent: this.spent });
    try {
      if (!this.vision || !this.remote || !this.driver) throw new Stop('wuwa-windows-host-required');
      if (farm && (!Number.isSafeInteger(rounds) || rounds < 1 || rounds > 20
        || typeof target !== 'string' || !/^[\p{L}\p{N}·：-]{2,32}$/u.test(target)
        || !categories.includes(category) || echo !== ['强敌讨伐', '声骸追踪'].includes(category))) {
        throw new Stop('wuwa-invalid-route');
      }
      if (farm && !echo && (!Number.isSafeInteger(budget) || budget > 240 || !Number.isSafeInteger(cost)
        || cost < 1 || cost * rounds > budget)) throw new Stop('wuwa-invalid-budget');
      if (echo && budget !== 0) throw new Stop('wuwa-invalid-budget');
      if (farm && !echo && !isReadOnly() && !this.journal) throw new Stop('journal-required');
      while (farm && this.rounds < rounds) {
        // 在导航之前排除重复任务，避免已知无法领取时仍然进本。提交前另有原子占位。
        if (!echo && !isReadOnly()) {
          const ticket = this.claimTicket();
          if (await this.journal.lookup(ticket)) throw new Stop('wuwa-duplicate-claim');
        }
        await this.navigate(echo);
        await this.authorize('battle');
        const outcome = await battle();
        this.guard();
        const ended = echo && outcome.status === 'ended';
        if (!outcome.entered || (!ended && outcome.status !== 'completed')) {
          throw new Stop(outcome.reason ?? 'wuwa-battle-unverified',
            ['failed', 'cancelled', 'blocked'].includes(outcome.status) ? outcome.status : 'uncertain');
        }
        if (echo) await this.collectEcho();
        else await this.claimWaveplates();
        this.rounds++;
        if (!echo && (this.rounds < rounds || this.goal.kind === 'wuwa_daily')) {
          await this.click('^(退出副本|返回大世界)$', 'leave-dungeon');
        }
      }
      const status = this.goal.kind === 'wuwa_daily' ? await this.claimDaily() : 'completed';
      return { status, ...summary() };
    } catch (error) {
      if (!(error instanceof Stop)) throw error;
      return { status: error.status, reason: error.message, ...summary() };
    }
  }
}
