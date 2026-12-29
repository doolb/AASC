import { AsyncLocalStorage } from 'node:async_hooks';

// 干跑与真实动作可以并行。异步链内只允许收紧权限，避免共享驱动时临时切换全局开关。
const inputMode = new AsyncLocalStorage();
export const isReadOnly = () => inputMode.getStore() === true;
export const withInputMode = (dryRun, work) => inputMode.run(isReadOnly() || dryRun !== false, work);

export function requireInput(action) {
  if (isReadOnly()) throw new Error('dry-run-input-blocked:' + action);
}

// 给宿主注入的触控、键鼠驱动同样加保护。设备查询由适配器自身的只读命令白名单处理。
export function guardDriver(driver) {
  if (!driver) return driver;
  return new Proxy(driver, {
    get(target, key) {
      const member = Reflect.get(target, key, target);
      if (typeof member !== 'function') return member;
      return (...args) => {
        requireInput(String(key));
        return Reflect.apply(member, target, args);
      };
    },
  });
}

export function checkAdbCommand(args, serial) {
  if (!isReadOnly()) return;
  if (args.length === 1 && args[0] === 'devices') return;
  if (args[0] !== '-s' || args[1] !== serial) requireInput('adb-target');
  const command = args.slice(2).join(' ');
  const reads = [
    /^exec-out screencap -p$/,
    /^shell dumpsys (activity activities|power|package [\w.]+)$/,
    /^shell pidof [\w.]+$/,
    /^shell ps -A -o PID,ARGS$/,
    /^shell uiautomator dump \/dev\/tty$/,
  ];
  if (!reads.some((pattern) => pattern.test(command))) requireInput('adb');
}
