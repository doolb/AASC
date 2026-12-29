'use strict';

// 验收包自己建立两个只含本机候选的真实端点，无需任何公网身份。每次运行只读取本轮进程的检查结果。
const assert = require('node:assert/strict');
const { adb, shell, app, target, until } = require('./test-android-validation.cjs');
const { idle, current, launcher } = require('./test-android-idle.cjs');
const marker = 'files/office-transport.once';
const local = async command => shell("run-as " + app + " sh -c '" + command + "'");

async function check() {
  assert.equal(process.env.VD_IDLE_PHONE, target);
  await idle({ preflight: true });
  assert((await current()).includes(launcher), '手机前台有其他程序');
  assert.equal(await local('test ! -e ' + marker + ' && echo ready'), 'ready');
  try {
    await local('mkdir -p files && touch ' + marker);
    await shell('am start -W --display 0 -n ' + app + '/crc6476820796901764d1.UnifiedActivity');
    const pid = await shell('pidof ' + app);
    assert.match(pid, /^\d+$/);
    const result = await until(async () => {
      const log = await adb('logcat', '-d', '--pid=' + pid, '-s', 'VDValidation:I');
      return log.match(/office-native (?:PASS|FAIL)[^\r\n]*/)?.[0];
    }, '安卓原生办公传输没有返回结果', 48000);
    assert.equal(result, 'office-native PASS rounds=3 display=98305 cancel=1', result);
    assert.equal(await local('test ! -e ' + marker + ' && echo consumed'), 'consumed');
    console.log(result);
  } finally {
    await local('rm -f ' + marker);
    await shell('am force-stop ' + app);
  }
}
check().catch(error => { console.error(error.message); process.exitCode = 1; });
