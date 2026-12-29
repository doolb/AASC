/** 常用键盘按键名到 Win32 虚拟键码（VK）的映射表，供 VirtualDesktop.Server v2 使用。 */
export const WIN32_VK_CODES = new Map([
  ['0', 0x30], ['1', 0x31], ['2', 0x32], ['3', 0x33], ['4', 0x34],
  ['5', 0x35], ['6', 0x36], ['7', 0x37], ['8', 0x38], ['9', 0x39],
  ['a', 0x41], ['b', 0x42], ['c', 0x43], ['d', 0x44], ['e', 0x45],
  ['f', 0x46], ['g', 0x47], ['h', 0x48], ['i', 0x49], ['j', 0x4A],
  ['k', 0x4B], ['l', 0x4C], ['m', 0x4D], ['n', 0x4E], ['o', 0x4F],
  ['p', 0x50], ['q', 0x51], ['r', 0x52], ['s', 0x53], ['t', 0x54],
  ['u', 0x55], ['v', 0x56], ['w', 0x57], ['x', 0x58], ['y', 0x59], ['z', 0x5A],
  ['esc', 0x1B], ['escape', 0x1B], ['space', 0x20], ['enter', 0x0D], ['tab', 0x09],
  ['lshift', 0xA0], ['shift', 0x10], ['lctrl', 0xA2], ['ctrl', 0x11], ['lalt', 0xA4], ['alt', 0x12],
  ['f1', 0x70], ['f2', 0x71], ['f3', 0x72], ['f4', 0x73],
  ['f5', 0x74], ['f6', 0x75], ['f7', 0x76], ['f8', 0x77], ['f9', 0x78],
]);

/** 解析键名或数字为合法 Win32 VK 码。 */
export const resolveVkCode = (key) => {
  if (Number.isInteger(key) && key >= 8 && key <= 254) return key;
  const code = WIN32_VK_CODES.get(String(key ?? '').trim().toLowerCase());
  if (!code) throw new Error(`unsupported win32 key: ${key}`);
  return code;
};

const normalizedCenter = (roi, screenSize) => {
  if (!roi) return null;
  if (Array.isArray(roi) && roi.length === 4) {
    return {
      x: Math.round(((roi[0] + roi[2]) / 2) * screenSize.width),
      y: Math.round(((roi[1] + roi[3]) / 2) * screenSize.height),
    };
  }
  const cx = roi.x + roi.width / 2;
  const cy = roi.y + roi.height / 2;
  const norm = roi.normalized === true || (cx <= 1 && cy <= 1);
  return {
    x: Math.round(norm ? cx * screenSize.width : cx),
    y: Math.round(norm ? cy * screenSize.height : cy),
  };
};

/**
 * Windows VirtualDesktop.Server v2 语义动作分发表（零长 if-else）。
 * 支持键盘短按/长按、组合键（如 Alt+1 释放终结技）、鼠标左右中键与相对视角转向。
 */
const WINDOWS_VD_HANDLERS = new Map([
  ['combat.normal_attack', async (action, profile, remote) => {
    const count = Math.max(1, Number(action.count ?? 1));
    const downTimeMs = Number(profile.attackDownTimeMs ?? 35);
    const intervalMs = Number(profile.attackIntervalMs ?? 90);
    for (let i = 0; i < count; i += 1) {
      await remote.click({ button: profile.attackButton ?? 'left', downTimeMs });
      if (i + 1 < count && intervalMs > 0) await new Promise((r) => setTimeout(r, intervalMs));
    }
  }],
  ['combat.hold_attack', async (action, profile, remote) => {
    const durationMs = Math.max(50, Number(action.durationMs ?? 500));
    await remote.click({ button: profile.attackButton ?? 'left', downTimeMs: durationMs });
  }],
  ['combat.skill', async (action, profile, remote) => {
    const slotKeys = profile.skillKeys ?? ['1', '2', '3', '4'];
    const key = slotKeys[action.slot ?? 0] ?? profile.defaultSkillKey ?? 'e';
    await remote.tap(resolveVkCode(key), Number(profile.keyDownTimeMs ?? 45));
  }],
  ['combat.ult', async (action, profile, remote) => {
    const slotKeys = profile.ultKeys ?? ['1', '2', '3', '4'];
    const key = slotKeys[action.slot ?? 0] ?? profile.defaultUltKey ?? 'r';
    const mode = profile.ultMode ?? 'hold';
    if (mode === 'alt-combo') {
      await remote.hold([resolveVkCode('lalt'), resolveVkCode(key)], Number(profile.ultHoldMs ?? 120));
    } else if (mode === 'hold') {
      await remote.tap(resolveVkCode(key), Number(profile.ultHoldMs ?? 550));
    } else {
      await remote.tap(resolveVkCode(key), Number(profile.keyDownTimeMs ?? 60));
    }
  }],
  ['combat.link', async (_action, profile, remote) => {
    await remote.tap(resolveVkCode(profile.linkKey ?? 'e'), Number(profile.keyDownTimeMs ?? 45));
  }],
  ['combat.recommend', async (_action, profile, remote) => {
    await remote.tap(resolveVkCode(profile.recommendKey ?? 'e'), Number(profile.keyDownTimeMs ?? 45));
  }],
  ['combat.switch_char', async (action, profile, remote) => {
    const switchKeys = profile.switchKeys ?? ['1', '2', '3', '4'];
    const key = switchKeys[action.slot ?? 0];
    if (!key) throw new Error(`missing switch key for slot ${action.slot}`);
    await remote.tap(resolveVkCode(key), Number(profile.keyDownTimeMs ?? 45));
  }],
  ['combat.dodge', async (_action, profile, remote) => {
    const dodgeKey = profile.dodgeKey ?? 'lshift';
    if (dodgeKey === 'mouse_right') {
      await remote.rightClick({ downTimeMs: Number(profile.dodgeDownTimeMs ?? 60) });
    } else {
      await remote.tap(resolveVkCode(dodgeKey), Number(profile.dodgeDownTimeMs ?? 60));
    }
  }],
  ['combat.lock_target', async (_action, profile, remote) => {
    const lockKey = profile.lockKey ?? 'mouse_middle';
    if (lockKey === 'mouse_middle') {
      await remote.middleClick({ downTimeMs: Number(profile.lockDownTimeMs ?? 30) });
    } else {
      await remote.tap(resolveVkCode(lockKey), Number(profile.lockDownTimeMs ?? 40));
    }
  }],
  ['combat.approach', async (action, profile, remote) => {
    const durationMs = Math.max(80, Number(action.durationMs ?? profile.approachDurationMs ?? 350));
    await remote.hold([resolveVkCode(profile.forwardKey ?? 'w')], durationMs);
  }],
  ['camera.turn', async (action, _profile, remote) => {
    await remote.mouseRelative(Number(action.dx ?? 0), Number(action.dy ?? 0));
  }],
  ['ui.click_point', async (action, _profile, remote) => {
    await remote.click({ x: action.x, y: action.y, button: action.button ?? 'left', downTimeMs: Number(action.downTimeMs ?? 30) });
  }],
  ['input.release_all', async (_action, _profile, remote) => {
    await remote.releaseAll();
  }],
]);

// 同一位置的限时滑动会由 Android 自动结束触控，避免分离的按下和松开在取消时留下持续输入。
async function touchButton(adb, point, durationMs) {
  if (durationMs === undefined) return adb.tap(point.x, point.y);
  if (!Number.isSafeInteger(durationMs) || durationMs < 1 || durationMs > 2000) throw new Error('invalid-combat-hold');
  return adb.swipe(point.x, point.y, point.x, point.y, durationMs);
}

/** Android ADB 手机触控语义动作分发表（按按钮 ROI 点击 / 虚拟摇杆滑动）。 */
const ANDROID_ADB_HANDLERS = new Map([
  ['combat.normal_attack', async (action, profile, adb, screenSize) => {
    const pt = normalizedCenter(profile.touchButtons?.attack, screenSize);
    if (!pt) throw new Error('android touch button missing: attack');
    const count = Math.max(1, Number(action.count ?? 1));
    for (let i = 0; i < count; i += 1) await adb.tap(pt.x, pt.y);
  }],
  ['combat.hold_attack', async (action, profile, adb, screenSize) => {
    const pt = normalizedCenter(profile.touchButtons?.attack, screenSize);
    if (!pt) throw new Error('android touch button missing: attack');
    await touchButton(adb, pt, action.durationMs ?? 500);
  }],
  ['combat.skill', async (action, profile, adb, screenSize) => {
    const roi = profile.touchButtons?.skills?.[action.slot ?? 0] ?? profile.touchButtons?.skill;
    const pt = normalizedCenter(roi, screenSize);
    if (!pt) throw new Error('android touch button missing: skill');
    await touchButton(adb, pt, action.durationMs);
  }],
  ['combat.ult', async (action, profile, adb, screenSize) => {
    const roi = profile.touchButtons?.ults?.[action.slot ?? 0] ?? profile.touchButtons?.ult;
    const pt = normalizedCenter(roi, screenSize);
    if (!pt) throw new Error('android touch button missing: ult');
    await adb.tap(pt.x, pt.y);
  }],
  ['combat.link', async (_action, profile, adb, screenSize) => {
    const pt = normalizedCenter(profile.touchButtons?.link, screenSize);
    if (!pt) throw new Error('android touch button missing: link');
    await adb.tap(pt.x, pt.y);
  }],
  ['combat.switch_char', async (action, profile, adb, screenSize) => {
    const pt = normalizedCenter(profile.touchButtons?.slots?.[action.slot ?? 0], screenSize);
    if (!pt) throw new Error(`android touch slot missing: ${action.slot}`);
    await adb.tap(pt.x, pt.y);
  }],
  ['combat.dodge', async (_action, profile, adb, screenSize) => {
    const pt = normalizedCenter(profile.touchButtons?.dodge, screenSize);
    if (!pt) throw new Error('android touch button missing: dodge');
    await adb.tap(pt.x, pt.y);
  }],
  ['combat.lock_target', async (_action, profile, adb, screenSize) => {
    const pt = normalizedCenter(profile.touchButtons?.lock, screenSize);
    if (!pt) throw new Error('android touch button missing: lock');
    await adb.tap(pt.x, pt.y);
  }],
  ['combat.approach', async (action, profile, adb, screenSize) => {
    const joy = profile.touchJoystick;
    const origin = normalizedCenter(joy?.originRoi, screenSize);
    if (!origin) throw new Error('android touch joystick origin missing');
    const radius = Math.round(Number(joy.radiusNorm ?? 0.08) * Math.min(screenSize.width, screenSize.height));
    const durationMs = Math.max(120, Number(action.durationMs ?? 350));
    await adb.swipe(origin.x, origin.y, origin.x, Math.max(0, origin.y - radius), durationMs);
  }],
  ['input.release_all', async () => {}],
]);

const TRANSPORT_TABLES = new Map([
  ['windows-vd', WINDOWS_VD_HANDLERS],
  ['android-adb', ANDROID_ADB_HANDLERS],
]);

/**
 * 跨端语义动作映射器：将统一战斗/UI语义动作映射为 Windows VirtualDesktop 键鼠或 Android ADB 触控。
 */
export class InputActionMapper {
  constructor({ transportKind = 'windows-vd', transport, inputProfile = {}, screenSize = { width: 1280, height: 800 } } = {}) {
    const table = TRANSPORT_TABLES.get(transportKind);
    if (!table) throw new Error(`unsupported transport kind: ${transportKind}`);
    if (!transport) throw new Error('underlying device transport is required');
    this.transportKind = transportKind;
    this.transport = transport;
    this.inputProfile = inputProfile;
    this.screenSize = screenSize;
    this.handlers = table;
  }

  /** 根据最新帧更新屏幕像素尺寸，确保手机触控比例坐标精确。 */
  setScreenSize(width, height) {
    if (Number.isInteger(width) && width > 0 && Number.isInteger(height) && height > 0) {
      this.screenSize = { width, height };
    }
  }

  async dispatch(action) {
    if (!action || typeof action.type !== 'string') throw new Error('semantic action.type is required');
    const handler = this.handlers.get(action.type);
    if (!handler) throw new Error(`unsupported semantic action for ${this.transportKind}: ${action.type}`);
    await handler(action, this.inputProfile, this.transport, this.screenSize);
    return { dispatched: true, transportKind: this.transportKind, action };
  }

  async releaseAll() {
    const handler = this.handlers.get('input.release_all');
    if (handler) await handler({ type: 'input.release_all' }, this.inputProfile, this.transport, this.screenSize);
  }
}
