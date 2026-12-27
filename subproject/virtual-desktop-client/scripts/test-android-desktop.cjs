'use strict';

// 真机只使用已安装的本轮独立包，沿用空闲和锁屏保护。操作者必须另行核对临时宿主的权限。
// 本脚本没有宿主密钥，不能修改宿主信任名单，也不接受来自手机的目标地址与命令。
const assert = require('node:assert/strict');
const { createInterface } = require('node:readline/promises');
const { adb, app, shell, until, target } = require('./test-android-validation.cjs');
const { idle, current, launcher } = require('./test-android-idle.cjs');
const activity = app + '/crc6476820796901764d1.UnifiedActivity';
const local = command => shell("run-as " + app + " sh -c '" + command + "'");
const processId = () => shell('pidof ' + app + ' || true');

async function main() {
  assert.equal(process.env.VD_IDLE_PHONE, target, '必须指定已授权的空闲设备');
  assert(process.stdin.isTTY, '本用例需要在终端核对宿主准入');
  await idle({ preflight: true });
  assert.equal(await processId(), '', '独立包已在运行，保留现状');
  assert.equal(await local('test ! -e files/vd-desktop-pin && test ! -e files/vd-desktop-go && echo ready'), 'ready');
  let seeded = false;
  let pid = '';
  try {
    await idle();
    await local('set -C; mkdir -p files && echo desktop > files/vd-idle-port');
    seeded = true;
    assert((await current()).includes(launcher));
    await shell('am start -W --display 0 -n ' + activity);
    pid = await until(processId, '没有启动独立验证包');
    assert.match(pid, /^[0-9]+$/);
    async function stages() {
      assert.equal(await processId(), pid, '测试进程已退出');
      const report = await adb('logcat', '-d', '--pid=' + pid, '-s', 'VDIdle:I');
      assert(!report.includes('failed desktop'), '独立桌面检查未通过');
      return report;
    }
    const fingerprint = await until(async () => {
      if (!(await stages()).includes('desktop pin ready')) return '';
      return local('cat files/vd-desktop-pin');
    }, '未收到本机公开指纹', 30000);
    assert.match(fingerprint, /^[a-f0-9]{64}$/i);
    console.log('本轮控制端 SHA-256', fingerprint);
    const terminal = createInterface({ input: process.stdin, output: process.stdout });
    try {
      const answer = await terminal.question('请仅在隔离的只读宿主上登记以上指纹，完成后输入 continue\n',
        { signal: AbortSignal.timeout(90000) });
      assert.equal(answer, 'continue');
    } finally { terminal.close(); }
    assert((await current()).includes(app + '/'));
    assert.equal(await processId(), pid);
    assert.equal(await local('cat files/vd-desktop-pin'), fingerprint);
    await local('set -C; echo go > files/vd-desktop-go');
    const report = await until(async () => {
      const result = await stages();
      return result.includes('desktop passed') && result;
    }, '等候出画和断开超时', 125000);
    for (const stage of ['desktop read-only', 'workspace orientation passed', 'desktop returned'])
      assert(report.includes(stage), '缺少阶段 ' + stage);
    const first = report.match(/desktop first ms=(\d+) transport=(\d+)/);
    const counters = report.match(/desktop active submitted=(\d+) rendered=(\d+)/);
    assert(first && counters && Number(counters[1]) > 0 && Number(counters[2]) > 0);
    console.log('通过  独立桌面只读、横竖屏、侧栏和断开返回，点击到首个有效显示回调毫秒', first[1],
      '传输选项', first[2], '提交', counters[1], '回调', counters[2]);
  } finally {
    if (pid && await processId() === pid) await shell('am force-stop ' + app);
    if (seeded && !await processId()) {
      await local('if test -f files/vd-idle-port && grep -Fqx desktop files/vd-idle-port; then rm files/vd-idle-port; fi');
      await local('rm -f files/vd-desktop-pin files/vd-desktop-go');
    }
  }
}

main().catch(error => {
  console.error(error.message.split('\n')[0].slice(0, 140));
  process.exitCode = 1;
});
