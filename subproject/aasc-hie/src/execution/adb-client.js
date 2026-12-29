import { checkAdbCommand, isReadOnly, requireInput } from './input-guard.js';
import { spawn } from 'node:child_process';

const DEFAULT_ADB_COMMAND = 'adb';
const DEFAULT_ADB_TIMEOUT_MS = 30_000;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** 以参数数组形式执行 ADB 子进程，附带超时保护防止僵死。 */
const runAdbCommand = (file, args, options = {}) => new Promise((resolvePromise, reject) => {
  const child = spawn(file, args, { cwd: options.cwd, stdio: ['ignore', 'pipe', 'pipe'], shell: false });
  const stdout = [];
  const stderr = [];
  const timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
    ? options.timeoutMs : DEFAULT_ADB_TIMEOUT_MS;
  let settled = false;
  const timer = setTimeout(() => {
    if (settled) return;
    settled = true;
    child.kill('SIGTERM');
    reject(new Error(`ADB command timed out after ${timeoutMs} ms (${[file, ...args].join(' ')})`));
  }, timeoutMs);
  timer.unref?.();
  child.stdout.on('data', (chunk) => stdout.push(chunk));
  child.stderr.on('data', (chunk) => stderr.push(chunk));
  child.once('error', (error) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    reject(error);
  });
  child.once('close', (exitCode) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    resolvePromise({ stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr), exitCode: exitCode ?? 1 });
  });
});

const successful = (result, file, args) => {
  if (result.exitCode !== 0) {
    throw new Error(`ADB command failed (${[file, ...args].join(' ')}): ${result.stderr?.toString('utf8').trim() || `exit code ${result.exitCode}`}`);
  }
  return result.stdout;
};

const coordinate = (value) => {
  if (!Number.isInteger(value) || value < 0) throw new Error('invalid tap coordinates');
};

const duration = (value) => {
  if (!Number.isInteger(value) || value < 0) throw new Error('invalid swipe duration');
};

const activityPart = (value, field, pattern) => {
  if (typeof value !== 'string' || !value.trim() || !pattern.test(value)) throw new Error(`invalid ${field}`);
};

const userIdValue = (value) => {
  if (!Number.isInteger(value) || value < 0) throw new Error('invalid user id');
  return String(value);
};

/** 从 dumpsys package 输出中解析指定 User 的 stopped=true/false 状态。 */
const parsePackageStopped = (output, userId = 0) => {
  const sectionPattern = new RegExp(`User\\s+${userId}:[\\s\\S]*?(?=User\\s+\\d+:|$)`);
  // 部分 ROM 只返回单一标志。存在多用户分段时，绝不能用其他用户的状态代替目标用户。
  const section = String(output).match(sectionPattern)?.[0] ?? (/\bUser\s+\d+:/.test(output) ? '' : String(output));
  const match = section.match(/\bstopped=(true|false)\b/);
  return match ? match[1] === 'true' : null;
};

/** 最小化、参数数组驱动的 ADB 适配器，支持唤醒与二次强停复查闭环。 */
export class AdbClient {
  constructor(options = {}) {
    if (typeof options.serial !== 'string' || !options.serial.trim()) throw new Error('ADB serial is required');
    this.serial = options.serial.trim();
    this.runner = options.runner ?? runAdbCommand;
    this.timeoutMs = options.timeoutMs;
    this.sleep = options.sleep ?? wait;
  }

  run(args) {
    checkAdbCommand(args, this.serial);
    const options = this.timeoutMs ? { timeoutMs: this.timeoutMs } : undefined;
    return options ? this.runner(DEFAULT_ADB_COMMAND, args, options) : this.runner(DEFAULT_ADB_COMMAND, args);
  }

  async listDevices() {
    const args = ['devices'];
    try {
      return successful(await this.run(args), DEFAULT_ADB_COMMAND, args).toString('utf8')
        .split(/\r?\n/).slice(1).map((line) => line.trim().split(/\s+/))
        .filter((parts) => parts.length >= 2 && parts[1] === 'device').map((parts) => parts[0]);
    } catch (error) { throw new Error('failed to list ADB devices', { cause: error }); }
  }

  async assertConnected() {
    if (!(await this.listDevices()).includes(this.serial)) throw new Error(`ADB device is not ready: ${this.serial}`);
  }

  async screenshot() {
    const args = ['-s', this.serial, 'exec-out', 'screencap', '-p'];
    try { return successful(await this.run(args), DEFAULT_ADB_COMMAND, args); }
    catch (error) { throw new Error(`failed to capture screenshot from ${this.serial}`, { cause: error }); }
  }

  async shell(...parts) {
    const args = ['-s', this.serial, 'shell', ...parts];
    return successful(await this.run(args), DEFAULT_ADB_COMMAND, args).toString('utf8');
  }

  async uiHierarchy() {
    if (isReadOnly()) {
      const xml = await this.shell('uiautomator', 'dump', '/dev/tty');
      if (!xml.includes('<hierarchy')) throw new Error('ADB UI hierarchy is invalid');
      return xml;
    }
    const output = await this.shell('uiautomator', 'dump', '/sdcard/aasc-hie-window.xml');
    if (!output.includes('dumped to: /sdcard/aasc-hie-window.xml')) throw new Error('ADB UI hierarchy capture failed');
    const xml = await this.shell('cat', '/sdcard/aasc-hie-window.xml');
    if (!xml.includes('<hierarchy')) throw new Error('ADB UI hierarchy is invalid');
    return xml;
  }

  async foregroundPackage() {
    const output = await this.shell('dumpsys', 'activity', 'activities');
    return output.match(/(?:mResumedActivity|topResumedActivity)[^\n]*?[\s=:]([\w.]+)\//)?.[1] ?? null;
  }

  /** 发送指定 Android keyevent（如 KEYCODE_WAKEUP / 4）。 */
  async keyevent(code) {
    const text = String(code ?? '').trim();
    if (!/^[A-Za-z0-9_]+$/.test(text)) throw new Error('invalid keyevent code');
    await this.shell('input', 'keyevent', text);
  }

  /** 检查屏幕是否处于点亮唤醒状态。 */
  async isScreenOn() {
    const output = await this.shell('dumpsys', 'power');
    if (/mWakefulness=Awake|Display Power:\s*state=ON/i.test(output)) return true;
    if (/mWakefulness=(?:Asleep|Dozing)|Display Power:\s*state=OFF/i.test(output)) return false;
    return null;
  }

  /** 安全唤醒息屏设备（使用 KEYCODE_WAKEUP，不使用会切换亮灭的电源键）。 */
  async wakeup() {
    await this.keyevent('KEYCODE_WAKEUP');
  }

  async back() { await this.shell('input', 'keyevent', '4'); }

  async launch(packageName) {
    activityPart(packageName, 'package name', /^[A-Za-z0-9._]+$/);
    await this.shell('monkey', '-p', packageName, '-c', 'android.intent.category.LAUNCHER', '1');
  }

  async forceStop(packageName, options = {}) {
    activityPart(packageName, 'package name', /^[A-Za-z0-9._]+$/);
    if (options.userId !== undefined) {
      await this.shell('am', 'force-stop', '--user', userIdValue(options.userId), packageName);
      return;
    }
    await this.shell('am', 'force-stop', packageName);
  }

  /** 查询目标包 PID 列表；pidof 无进程返回非零退出码属于预期正常现象。 */
  async pidof(packageName) {
    activityPart(packageName, 'package name', /^[A-Za-z0-9._]+$/);
    const args = ['-s', this.serial, 'shell', 'pidof', packageName];
    const result = await this.run(args);
    if (result.exitCode === 1 && !result.stderr?.length) return [];
    successful(result, DEFAULT_ADB_COMMAND, args);
    return result.stdout.toString('utf8').trim().split(/\s+/).filter((token) => /^\d+$/.test(token)).map(Number);
  }

  // pidof 只覆盖进程名完全相同的进程。另读命令行首字段，避免遗漏包名后带冒号的云串流服务。
  async packageProcesses(packageName) {
    activityPart(packageName, 'package name', /^[A-Za-z0-9._]+$/);
    const rows = (await this.shell('ps', '-A', '-o', 'PID,ARGS')).trim().split(/\r?\n/);
    if (!/^PID\s+/.test(rows[0]) || rows.length < 2) throw new Error('process-list-unavailable');
    return rows.slice(1).flatMap((row) => {
      const [, pid, name] = row.match(/^\s*(\d+)\s+(\S+)/) ?? [];
      return name === packageName || name?.startsWith(packageName + ':') ? [Number(pid)] : [];
    });
  }

  /** 查询包在指定用户下的 stopped 状态。 */
  async isPackageStopped(packageName, userId = 0) {
    activityPart(packageName, 'package name', /^[A-Za-z0-9._]+$/);
    const output = await this.shell('dumpsys', 'package', packageName);
    return parsePackageStopped(output, Number(userIdValue(userId)));
  }

  /**
   * 有界强停与间隔复查闭环（兼容首次强停后进程重现的云游戏客户端）。
   * 仅当无主/子进程且 stopped=true 且前台已离开目标包时才判定停止成功。
   */
  async forceStopAndVerify(packageName, { userId = 0, retries = 2, delayMs = 3000 } = {}) {
    activityPart(packageName, 'package name', /^[A-Za-z0-9._]+$/);
    const uid = Number(userIdValue(userId));
    const maxAttempts = Math.max(1, Math.min(5, Number(retries) || 2));
    let lastCheck = { pids: [], packageStopped: null, foreground: null };
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      await this.forceStop(packageName, { userId: uid });
      if (delayMs > 0) await this.sleep(delayMs);
      const [main, processes, packageStopped, foreground] = await Promise.all([
        this.pidof(packageName),
        this.packageProcesses(packageName),
        this.isPackageStopped(packageName, uid),
        this.foregroundPackage(),
      ]);
      const pids = [...new Set([...main, ...processes])];
      lastCheck = { pids, packageStopped, foreground };
      if (pids.length === 0 && packageStopped === true && foreground && foreground !== packageName) {
        return { stopped: true, attempts: attempt, ...lastCheck };
      }
    }
    return { stopped: false, attempts: maxAttempts, reason: 'process-or-package-still-active', ...lastCheck };
  }

  async tap(x, y) {
    requireInput('adb');
    coordinate(x); coordinate(y);
    const args = ['-s', this.serial, 'shell', 'input', 'tap', String(x), String(y)];
    try { successful(await this.run(args), DEFAULT_ADB_COMMAND, args); }
    catch (error) { throw new Error(`failed to tap ${x},${y} on ${this.serial}`, { cause: error }); }
  }

  async swipe(x1, y1, x2, y2, durationMs = 300) {
    requireInput('adb');
    coordinate(x1); coordinate(y1); coordinate(x2); coordinate(y2); duration(durationMs);
    const args = ['-s', this.serial, 'shell', 'input', 'swipe', String(x1), String(y1), String(x2), String(y2), String(durationMs)];
    try { successful(await this.run(args), DEFAULT_ADB_COMMAND, args); }
    catch (error) { throw new Error(`failed to swipe on ${this.serial}`, { cause: error }); }
  }

  async startActivity(packageName, activityName, displayId = 0) {
    requireInput('adb');
    activityPart(packageName, 'package name', /^[A-Za-z0-9._]+$/);
    activityPart(activityName, 'activity name', /^[A-Za-z0-9._$]+$/);
    if (!Number.isInteger(displayId) || displayId < 0) throw new Error('invalid display id');
    const args = ['-s', this.serial, 'shell', 'am', 'start', '--display', String(displayId), '-n', `${packageName}/${activityName}`];
    try { successful(await this.run(args), DEFAULT_ADB_COMMAND, args); }
    catch (error) { throw new Error(`failed to start ${packageName}/${activityName} on ${this.serial}`, { cause: error }); }
  }
}
