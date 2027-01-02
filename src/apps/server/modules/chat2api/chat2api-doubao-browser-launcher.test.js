const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { createDoubaoBrowserLauncher } = require('./chat2api-doubao-browser-launcher');

test('首次采用旧受管profile作为统一目录，后续账号变化不切换目录或重启', async t => {
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'aasc-profile-adopt-'));
  t.after(() => fs.rm(rootDir, { recursive: true, force: true }));
  const legacy = path.join(rootDir, 'browser-profiles', 'doubao', '1234567890abcdef12345678');
  await fs.mkdir(legacy, { recursive: true });
  await fs.writeFile(path.join(legacy, 'keep.txt'), 'preserve');
  let closes = 0;
  const browser = { connected: true, disconnect() {}, targets: () => [],
    close: async () => { closes++; },
    target: () => ({ createCDPSession: async () => ({ send: async () => ({ arguments: [`--user-data-dir=${legacy}`] }), detach: async () => {} }) }) };
  const launcher = createDoubaoBrowserLauncher({ rootDir, probe: async () => ({}), connect: async () => browser,
    spawnBrowser: () => { throw new Error('不应启动新浏览器'); } });
  const config = { mode: 'browser-fetch', accountId: '', browserExecutable: 'vivaldi', debugPort: 9224 };
  await launcher.open(config, 'first'); await launcher.open(config, 'second');
  assert.equal(closes, 0); assert.equal(launcher.profilePath(), legacy);
  const stored = JSON.parse(await fs.readFile(path.join(rootDir, 'browser-profiles', 'shared-browser-profile.json'), 'utf8'));
  assert.equal(stored.directory, legacy);
  assert.equal(await fs.readFile(path.join(legacy, 'keep.txt'), 'utf8'), 'preserve');
  await launcher.close();
});

test('Windows 无桌面启动优先 Edge，尊重指定路径，复用同一受管实例', async t => {
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'aasc-win-login-'));
  t.after(() => fs.rm(rootDir, { recursive: true, force: true }));
  const calls = [];
  const config = { platform: 'win32', rootDir, env: { ProgramFiles: 'C:\\Program Files' },
    probe: async () => { throw new Error('unused'); }, isFile: async file => !file.includes('missing'),
    spawnBrowser: (...args) => { calls.push(args); return { exitCode: null, on() {} }; },
    connect: async () => ({ connected: true, close: async () => {},
      target: () => ({ createCDPSession: async () => ({ send: async () => ({ arguments: calls.at(-1)[1] }), detach: async () => {} }) }) }) };
  const launcher = createDoubaoBrowserLauncher(config);
  t.after(() => launcher.close());
  await launcher.open({}, 'first');
  await launcher.open({}, 'second');
  assert.equal(calls.length, 1);
  const [exe, args, options] = calls[0];
  assert.equal(exe, 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe');
  assert.ok(args.includes('--headless=new') && args.includes('--remote-debugging-address=127.0.0.1'));
  assert.equal(options.shell, false);
  assert.equal(options.windowsHide, true);
  const browserExecutable = 'D:\\应用 软件\\chrome.exe';
  await launcher.open({ browserExecutable }, 'first');
  assert.equal(calls[1][0], browserExecutable);
  await assert.rejects(launcher.open({ browserExecutable: 'D:\\missing\\chrome.exe' }, 'first'), /path_invalid/);
  await assert.rejects(createDoubaoBrowserLauncher({ ...config, env: {} }).open({}, 'first'), /not_found/);
  await assert.rejects(createDoubaoBrowserLauncher({ ...config, probe: async () => ({}),
    connect: async () => { throw new Error('other service'); } }).open({}, 'first'), /port_busy/);
  assert.equal(calls.length, 2);
});
