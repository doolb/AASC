/**
 * 将公开排轴或出招表的有限语法转换成 AASC 自己的动作数据。
 * 输入来自单次目标，只读普通数据，不访问文件、网络、Python 或任意按键接口。
 * 编译失败只返回稳定的错误码，避免把用户输入和角色名写入日志。
 */
export class CombatScriptError extends Error {}

const fail = (reason = 'invalid-combat-script') => { throw new CombatScriptError(reason); };
const MAX_COMMANDS = 128;
const MAX_TEXT_LENGTH = 4096;
const MAX_PLANS = 16;
// 只有本模块创建并冻结过的结果才能直接交给下一层。普通 JSON 不能冒充已编译的动作表。
const preparedPrograms = new WeakSet();
const command = (type, params = {}) => Object.freeze({ type, ...params });

function fields(value, names) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) fail();
  const keys = Object.keys(value);
  if (keys.length !== names.length || names.some((name) => !Object.hasOwn(value, name))) fail('invalid-combat-script-fields');
}

function milliseconds(value, min = 1, max = 30_000) {
  // 参数统一以秒为单位，只允许非负十进制，拒绝 NaN、指数、负时长与无上限长按。
  if (!['string', 'number'].includes(typeof value) || !/^(?:\d{1,3}(?:\.\d{1,3})?|\.\d{1,3})$/.test(String(value))) {
    fail('invalid-combat-script-duration');
  }
  const ms = Math.round(Number(value) * 1000);
  if (ms < min || ms > max) fail('invalid-combat-script-duration');
  return ms;
}

function sequence(text, parse, separator = /[,\n]/) {
  if (typeof text !== 'string' || text.length > MAX_TEXT_LENGTH) fail('invalid-combat-script-length');
  const tokens = text.split(separator).map((s) => s.trim()).filter(Boolean);
  if (!tokens.length || tokens.length > MAX_COMMANDS) fail('invalid-combat-script-length');
  const steps = tokens.map(parse);
  if (steps.every((step) => step.type === 'wait')) fail('empty-combat-script');
  return Object.freeze(steps);
}

function endfieldToken(token) {
  if (token === 'e') return command('combat.link');
  const cast = /^(ult_)?([1-4])$/.exec(token);
  if (cast) return command(cast[1] ? 'combat.ult' : 'combat.skill', { slot: Number(cast[2]) - 1 });
  const timed = /^(sleep|normal)_(.+)$/.exec(token);
  if (!timed) fail('unsupported-combat-script-command');
  const wait = timed[1] === 'sleep';
  return command(wait ? 'wait' : 'normal', { durationMs: milliseconds(timed[2], wait ? 0 : 1) });
}

// 只解析单个标识符和可选的一个数字参数。拒绝属性访问、嵌套调用与任意按键。
function parseAction(token, handlers) {
  const match = /^([a-z_]+)(?:\(\s*([.\d]*)\s*\))?$/.exec(token);
  const handler = match && handlers.get(match[1]);
  if (!handler) fail('unsupported-combat-script-command');
  return handler(match[2] || undefined);
}

const simple = (type) => (arg) => {
  if (arg !== undefined) fail('unexpected-combat-script-argument');
  return command(type);
};
const wait = (arg) => command('wait', { durationMs: milliseconds(arg, 0) });

const nteActions = new Map([
  ['skill', (arg) => command('combat.skill', arg ? { durationMs: milliseconds(arg, 1, 2000) } : {})],
  ['ultimate', simple('combat.ult')],
  ['l_click', (arg) => command('combat.normal_attack', arg ? { repeatMs: milliseconds(arg) } : {})],
  ['l_hold', (arg) => command('combat.hold_attack', { durationMs: milliseconds(arg ?? 0.5, 50, 2000) })],
  ['wait', wait],
]);

// 蓝色星原使用本项目的纯数据动作集，和工坊可执行的角色模块无关。
const blueStarActions = new Map([
  ['attack', simple('combat.normal_attack')],
  ['skill', simple('combat.skill')],
  ['ultimate', simple('combat.ult')],
  ['link', simple('combat.link')],
  ['dodge', simple('combat.dodge')],
  ['wait', wait],
  ['switch', (arg) => {
    if (!/^[1-3]$/.test(arg ?? '')) fail('invalid-combat-script-slot');
    return command('combat.switch_char', { slot: Number(arg) - 1 });
  }],
]);

const dnaActions = new Map([
  ['普攻', 'combat.normal_attack'], ['按住普攻', 'combat.hold_attack'],
  ['战技', 'combat.skill'], ['终结技', 'combat.ult'],
]);

function compileDna({ settings }) {
  fields(settings, ['技能', '释放间隔']);
  const type = dnaActions.get(settings.技能);
  if (!type) fail('unsupported-combat-script-command');
  const intervalMs = milliseconds(settings.释放间隔, 100);
  // 单次按住有释放上限，避免永远保持鼠标按下，也给取消和结算检测留出机会。
  const params = type === 'combat.hold_attack' ? { durationMs: Math.min(1000, intervalMs) } : {};
  return { intervalMs, steps: Object.freeze([command(type, params)]) };
}

function roster(team, wildcards) {
  if (!Array.isArray(team) || team.length !== 3) fail('invalid-combat-team');
  // 使用 Array.from 检出稀疏数组。只有方案里的显式 null 允许匹配任意已核实的角色。
  const members = Array.from(team, (name) => {
    if (wildcards && name === null) return null;
    if (typeof name !== 'string' || name.length > 50 || !name.trim()) fail('invalid-combat-team');
    return name.trim().normalize('NFC');
  });
  const named = members.filter(Boolean);
  if (new Set(named).size !== named.length) fail('invalid-combat-team');
  return members;
}

function compileBlueStar({ plans }, context) {
  if (!Array.isArray(plans) || !plans.length || plans.length > MAX_PLANS) fail('invalid-combat-plans');
  const seen = new Set();
  const candidates = Array.from(plans, (plan) => {
    fields(plan, ['id', 'team', 'sequence']);
    if (typeof plan.id !== 'string' || !/^[a-zA-Z0-9_-]{1,48}$/.test(plan.id) || seen.has(plan.id)) {
      fail('invalid-combat-plan-id');
    }
    seen.add(plan.id);
    return {
      planId: plan.id,
      team: roster(plan.team, true),
      steps: sequence(plan.sequence, (token) => parseAction(token, blueStarActions)),
    };
  });
  if (context?.teamVerified !== true) fail('combat-team-unverified');
  const current = roster(context.team, false);
  const chosen = candidates.find((item) => item.team.every((name, i) => name === null || name === current[i]));
  if (!chosen) fail('combat-team-not-matched');
  return { planId: chosen.planId, steps: chosen.steps };
}

// 文件格式与可用设备同时受限。任何未声明的语句、字段或平台组合都会使整个目标停止。
const formats = new Map([
  ['ok-end-field', {
    profileId: 'endfield-pc-combat', field: 'sequence',
    parse: (source) => ({ steps: sequence(source.sequence, endfieldToken, /[,，]/) }),
  }],
  ['ok-duet-night-abyss', { profileId: 'dna-pc-periodic-combat', field: 'settings', parse: compileDna }],
  ['ok-nte', {
    profileId: 'yihuan-cloud-android-combat', field: 'combo',
    parse: (source) => ({ steps: sequence(source.combo, (token) => parseAction(token, nteActions)) }),
  }],
  ['aasc-blue-star', { profileId: 'blue-star-cloud-android-combat', field: 'plans', parse: compileBlueStar }],
]);

/** 每个目标先整份解析，禁止先执行合法前缀再发现后续指令不支持。 */
export function compileCombatScript(profile, source, context) {
  const format = profile?.scriptFormat;
  const spec = formats.get(format);
  if (!spec || spec.profileId !== profile.id || source?.format !== format) fail('combat-script-profile-mismatch');
  fields(source, ['format', spec.field]);
  const program = Object.freeze({ format, ...spec.parse(source, context) });
  preparedPrograms.add(program);
  return program;
}

/** 高层已在会话之前编译，独立调用则在进入战斗之前按同一规则编译。 */
export function resolveCombatProgram(profile, source, context) {
  if (preparedPrograms.has(source) && source.format === profile.scriptFormat
    && formats.get(source.format)?.profileId === profile.id) return source;
  return compileCombatScript(profile, source, context);
}
