'use strict';

const assert = require('node:assert/strict');
const { execFile, execFileSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { promisify } = require('node:util');

const deploy = path.join(__dirname, '..', 'deploy', 'systemd');
const names = ['vd-relay.service', 'vd-relay-health.timer', 'vd-relay-health.service', 'vd-relay-recover.service'];

// verify 不会替我们执行 enable。按模板的安装目标构造临时依赖，避免读取已安装的同名单元。
function verify(scope) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-verify-'));
  const source = scope === 'user' ? path.join(deploy, 'user') : deploy;
  const target = scope === 'user' ? 'default.target' : 'multi-user.target';
  try {
    for (const name of names) fs.copyFileSync(path.join(source, name), path.join(folder, name));
    for (const [owner, unit] of [[target, names[0]], [names[0], names[1]]]) {
      const wants = path.join(folder, owner + '.wants');
      fs.mkdirSync(wants);
      fs.symlinkSync('../' + unit, path.join(wants, unit));
    }
    const env = { ...process.env, XDG_RUNTIME_DIR: folder, SYSTEMD_UNIT_PATH: folder + ':/usr/lib/systemd/' + scope };
    execFileSync('systemd-analyze', ['--' + scope, '--man=no', '--generators=no', '--recursive-errors=one',
      'verify', ...names.map(name => path.join(folder, name))], { env, stdio: 'inherit', timeout: 20000 });
    console.log(scope + ' 单元和启用依赖通过验证');
  } finally {
    // 仅清理 mkdtemp 返回的独占目录，里面只有本次复制的模板和两个相对链接。
    fs.rmSync(folder, { recursive: true, force: true });
  }
}

// systemctl 等待 oneshot 时必须让出事件循环，否则同一进程的 HTTP 探针无法响应。
const run = promisify(execFile);
async function ctl(...args) {
  const { stdout } = await run('/usr/bin/systemctl', ['--user', '--no-pager', ...args], { timeout: 30000 });
  return stdout.trim();
}
const property = (unit, field) => ctl('show', unit, '--property=' + field, '--value');

async function until(description, seconds, check, signal) {
  const end = performance.now() + seconds * 1000;
  do {
    signal.throwIfAborted();
    if (await check()) return;
    await delay(300, undefined, { signal });
  } while (performance.now() < end);
  throw new Error('等待超时：' + description);
}

async function exercise() {
  const runtime = process.env.XDG_RUNTIME_DIR;
  assert.ok(runtime && path.isAbsolute(runtime) && process.getuid() !== 0 &&
    fs.statSync(runtime).uid === process.getuid(), '请在独立的普通用户 systemd 会话中演练');
  assert.equal(await property('vd-relay.service', 'LoadState'), 'not-found', '演练禁止使用已安装 Relay 的用户管理器');
  const folder = path.join(runtime, 'systemd', 'user');
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
  assert.equal(fs.realpathSync(folder), folder);
  const prefix = 'vd-check-' + randomUUID();
  const [main, timer, health, recover] = names.map(name => name.replace('vd-relay', prefix));
  const created = [];
  const wants = path.join(folder, main + '.wants');
  let linked = false;
  let loaded = false;
  let requests = 0;
  let status = 200;
  let ok = true;
  const server = http.createServer((req, res) => {
    if (req.url !== '/vd-relay/healthz') return res.writeHead(404).end();
    requests++;
    res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ok }));
  });
  const cancel = new AbortController();
  const interrupt = () => cancel.abort();
  process.once('SIGINT', interrupt);
  process.once('SIGTERM', interrupt);
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    for (const name of names) {
      // 不加载真实启动器，不把任何启动参数、数据、密钥或公网地址带入演练。
      const unit = name.replace('vd-relay', prefix);
      const text = fs.readFileSync(path.join(deploy, 'user', name), 'utf8')
        .replace(/^WorkingDirectory=.*$/m, 'WorkingDirectory=/tmp')
        .replace(/^ExecStart=\/bin\/sh .*start-public\.sh$/m, 'ExecStart=/usr/bin/sleep infinity')
        .replace(/\bvd-relay(?=[.-])/g, prefix)
        .replace('127.0.0.1:38970', '127.0.0.1:' + server.address().port);
      assert.doesNotMatch(text, /start-public\.sh|vd-relay[.-]|:38970\//);
      fs.writeFileSync(path.join(folder, unit), text, { flag: 'wx', mode: 0o600 });
      created.push(unit);
    }
    fs.mkdirSync(wants, { mode: 0o700 });
    linked = true;
    fs.symlinkSync('../' + timer, path.join(wants, timer));
    await ctl('daemon-reload');
    loaded = true;
    await ctl('start', main);
    const first = await property(main, 'MainPID');
    assert.ok(Number(first) > 0);
    assert.equal(await property(timer, 'ActiveState'), 'active');
    console.log('等待隔离定时器第一次触发，约 60 秒');
    await until('健康探针', 85, async () => requests === 1 &&
      await property(health, 'ActiveState') === 'inactive', cancel.signal);
    assert.equal(await property(health, 'Result'), 'success');
    assert.equal(await property(main, 'MainPID'), first);

    const changed = async old => {
      const pid = await property(main, 'MainPID');
      return Number(pid) > 0 && pid !== old;
    };
    await ctl('kill', '--signal=TERM', main);
    await until('进程自动恢复', 18, () => changed(first), cancel.signal);
    const second = await property(main, 'MainPID');
    assert.equal(await property(main, 'NRestarts'), '1');
    status = 503;
    requests = 0;
    await assert.rejects(ctl('start', health));
    status = 200;
    assert.equal(requests, 3);
    assert.equal(await property(health, 'Result'), 'exit-code');
    await until('健康检查触发恢复', 18, () => changed(second), cancel.signal);
    assert.equal(await property(recover, 'Result'), 'success');
    assert.equal(await property(timer, 'ActiveState'), 'active');

    // HTTP 200 无法触发 curl 重试，正文不匹配由 shell 判失败，独立验证这一条路径。
    const third = await property(main, 'MainPID');
    ok = false;
    requests = 0;
    await assert.rejects(ctl('start', health));
    ok = true;
    assert.equal(requests, 1);
    assert.equal(await property(health, 'Result'), 'exit-code');
    await until('错误正文触发恢复', 18, () => changed(third), cancel.signal);
    const fourth = await property(main, 'MainPID');
    await assert.rejects(ctl('start', recover));
    assert.equal(await property(recover, 'Result'), 'start-limit-hit');
    assert.equal(await property(main, 'MainPID'), fourth);
    await ctl('reset-failed', recover);
    await ctl('stop', main);
    assert.equal(await property(timer, 'ActiveState'), 'inactive');
    await ctl('start', recover);
    assert.equal(await property(main, 'ActiveState'), 'inactive');
    console.log('定时检查、进程重启、503 三次请求、错误正文单次请求、两次恢复后限频、手动停服均通过');
  } finally {
    server.close();
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', interrupt);
    if (created.length) {
      // 若管理器失联，保留文件和名称以便按名停止，不允许隐藏清理错误或遗留无名进程。
      if (loaded) {
        try {
          await ctl('stop', ...created);
          // 已完成的 oneshot 可能已被管理器回收，批量 reset-failed 会将其误报为清理失败。
          for (const unit of created) {
            if (await property(unit, 'ActiveState') === 'failed') await ctl('reset-failed', unit);
            assert.equal(await property(unit, 'ActiveState'), 'inactive', unit);
          }
        } catch (error) {
          throw new Error('请检查隔离单元 ' + prefix + ' 的清理状态：' + error.message);
        }
      }
      if (linked) {
        fs.rmSync(path.join(wants, timer), { force: true });
        fs.rmdirSync(wants);
      }
      for (const unit of created) fs.unlinkSync(path.join(folder, unit));
      await ctl('daemon-reload');
    }
  }
}

async function main() {
  const recovery = process.argv[2] === '--recovery';
  if (process.platform !== 'linux') {
    assert.ok(!recovery, '恢复演练需要 Linux 用户级 systemd');
    console.log('非 Linux 环境已完成模板检查，跳过 systemd-analyze');
    return;
  }
  verify('system');
  verify('user');
  if (recovery) await exercise();
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
