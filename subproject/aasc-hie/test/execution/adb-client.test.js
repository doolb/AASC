import { describe, expect, it } from 'vitest';
import { AdbClient } from '../../src/execution/adb-client.js';

describe('AdbClient', () => {
  it('不从其他用户分区推断目标用户已停止', async () => {
    const client = new AdbClient({ serial: 'mock', runner: async () => ({
      exitCode: 0, stdout: Buffer.from('User 10: stopped=true\nUser 11: stopped=false\n'), stderr: Buffer.alloc(0),
    }) });
    await expect(client.isPackageStopped('example.app', 0)).resolves.toBeNull();
    await expect(client.isPackageStopped('example.app', 11)).resolves.toBe(false);
  });
  it('不会把失败的界面采集当作有效数据', async () => {
    const client = new AdbClient({ serial: 'device-1', runner: async () => ({ exitCode: 0, stdout: Buffer.from('ERROR: could not get idle state'), stderr: Buffer.alloc(0) }) });
    await expect(client.uiHierarchy()).rejects.toThrow('hierarchy capture failed');
  });
  it('uses argument arrays and validates inputs before the runner', async () => {
    const calls = [];
    const client = new AdbClient({ serial: 'device-1', runner: async (file, args) => {
      calls.push({ file, args });
      return { stdout: Buffer.from(''), stderr: Buffer.from(''), exitCode: 0 };
    } });

    await client.tap(100, 200);
    await client.swipe(1, 2, 3, 4, 250);
    expect(calls).toEqual([
      { file: 'adb', args: ['-s', 'device-1', 'shell', 'input', 'tap', '100', '200'] },
      { file: 'adb', args: ['-s', 'device-1', 'shell', 'input', 'swipe', '1', '2', '3', '4', '250'] },
    ]);
    await expect(client.tap(-1, 2)).rejects.toThrow('invalid tap coordinates');
    expect(calls).toHaveLength(2);
  });

  it('requires an explicit serial and only reports the selected device', async () => {
    const client = new AdbClient({ serial: 'device-2', runner: async () => ({ stdout: Buffer.from('List of devices attached\ndevice-1\tdevice\ndevice-2\tdevice\n'), stderr: Buffer.from(''), exitCode: 0 }) });

    await expect(client.listDevices()).resolves.toEqual(['device-1', 'device-2']);
    expect(() => new AdbClient({ runner: async () => ({ stdout: Buffer.from(''), stderr: Buffer.from(''), exitCode: 0 }) })).toThrow('ADB serial is required');
    await expect(new AdbClient({ serial: 'device-3', runner: async () => ({ stdout: Buffer.from('List of devices attached\ndevice-1\tdevice\n'), stderr: Buffer.from(''), exitCode: 0 }) }).assertConnected()).rejects.toThrow('device-3');
  });

  it('支持息屏唤醒与二次 force-stop --user 0 复查闭环', async () => {
    let stopCalls = 0;
    const client = new AdbClient({
      serial: 'device-1',
      sleep: async () => {},
      runner: async (_file, args) => {
        const joined = args.join(' ');
        if (joined.includes('dumpsys power')) return { exitCode: 0, stdout: Buffer.from('mWakefulness=Asleep'), stderr: Buffer.alloc(0) };
        if (joined.includes('am force-stop --user 0')) { stopCalls += 1; return { exitCode: 0, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) }; }
        if (joined.includes('ps -A')) return { exitCode: 0, stdout: Buffer.from('PID ARGS\n1 init'), stderr: Buffer.alloc(0) };
        if (joined.includes('pidof')) {
          return stopCalls === 1
            ? { exitCode: 0, stdout: Buffer.from('12345\n'), stderr: Buffer.alloc(0) }
            : { exitCode: 1, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) };
        }
        if (joined.includes('dumpsys package')) {
          return { exitCode: 0, stdout: Buffer.from(`User 0: stopped=${stopCalls >= 2 ? 'true' : 'false'}`), stderr: Buffer.alloc(0) };
        }
        if (joined.includes('dumpsys activity')) {
          return { exitCode: 0, stdout: Buffer.from('topResumedActivity=com.sec.android.app.launcher/.Launcher'), stderr: Buffer.alloc(0) };
        }
        return { exitCode: 0, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) };
      },
    });
    expect(await client.isScreenOn()).toBe(false);
    await client.wakeup();
    const stopRes = await client.forceStopAndVerify('com.manjuu.promilia.cloud', { retries: 2, delayMs: 0 });
    expect(stopRes).toMatchObject({ stopped: true, attempts: 2, pids: [] });
  });

  it('即使包标志为 stopped，仍有子进程时不得误报退出', async () => {
    const client = new AdbClient({ serial: 'fake', runner: async () => ({ exitCode: 0, stdout: Buffer.from('') }) });
    client.pidof = async () => [];
    client.isPackageStopped = async () => true;
    client.foregroundPackage = async () => 'other';
    client.shell = async (command) => command === 'ps' ? 'PID ARGS\n1 system\n21 game.demo:cloud\n40 game.demo2' : '';
    expect(await client.forceStopAndVerify('game.demo', { delayMs: 0, retries: 1 }))
      .toMatchObject({ packageStopped: true, stopped: false, pids: [21] });
  });
});
