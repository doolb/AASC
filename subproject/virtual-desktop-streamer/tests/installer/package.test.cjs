const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { execFile } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { promisify } = require('node:util');
const yauzl = require('yauzl');
const { validateName, checkedFile, writeBundle, collectPublish } = require('../../scripts/package-installer.cjs');

async function workspace(t) {
    const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'vd-installer-test-'));
    t.after(async () => fs.rm(folder, { recursive: true, force: true }));
    return folder;
}

test('包内只允许不含设备名、盘符和越界段的相对路径', () => {
    for (const value of ['..', '/a', 'D:/test', 'a/../b', 'a//b', 'a/./b', 'x\\x', 'NUL', 'COM7.exe', 'x/a.', 'a:*', 'a%20b']) {
        assert.throws(() => validateName(value), /不安全/);
    }
    validateName('AASC/Tools/BrowserMedia/012345abcdef/core/Client.Core.exe');
    validateName('AASC/Tools/WintabBridge/012345abcdef/x64/wintab32.dll');
    validateName('AASC/Tools/WintabBridge/012345abcdef/x86/wintab32.dll');
});

test('原包校验拒绝被替换的输入和目录', async t => {
    const folder = await workspace(t);
    const setup = path.join(folder, 'setup.exe');
    await fs.writeFile(setup, 'test');
    const digest = createHash('sha256').update('test').digest('hex');
    assert.equal((await checkedFile(setup, digest)).bytes, 4);
    await fs.appendFile(setup, 'other');
    await assert.rejects(checkedFile(setup, digest), /不匹配/);
    await assert.rejects(checkedFile(folder), /普通文件/);
});

test('三个工作程序可共享字节，同名大小写冲突在开始写档之前失败', async t => {
    const folder = await workspace(t);
    const file = path.join(folder, 'runtime.dll');
    await fs.writeFile(file, '共享运行库');
    const component = await checkedFile(file);
    const list = ['browser', 'core', 'features'].map(dir => ({ ...component, path: dir + '/runtime.dll' }));
    const output = path.join(folder, 'setup.zip');
    await assert.rejects(writeBundle(output, 'abcdef012345', [...list,
        { ...component, path: 'Browser/RUNTIME.dll' }]), /路径重复/);
    const result = await writeBundle(output, 'abcdef012345', list);
    assert.equal(result.files, 3);
    assert.equal(result.unique, 1);
    assert.equal(result.installedBytes, 3 * component.bytes);
    assert.equal(result.digest, (await checkedFile(output)).sha256);
    const zip = await promisify(yauzl.open)(output, { lazyEntries: true });
    assert.equal(zip.entryCount, 2);
    zip.close();
});

test('打包目录遇到调试产物、用户配置和未声明的文件立即停止', async t => {
    const folder = await workspace(t);
    for (const file of ['admin-token.txt', 'host.json', 'remote-gamepad.json', 'client.pdb', 'old.zip', 'key.pfx']) {
        const source = path.join(folder, file);
        await fs.writeFile(source, 'example');
        await assert.rejects(collectPublish(folder, 'browser/', []), /未声明/);
        await fs.unlink(source);
    }
    await fs.writeFile(path.join(folder, 'BrowserMedia.exe'), 'worker');
    const list = [];
    await collectPublish(folder, 'browser/', list);
    assert.deepEqual(list.map(item => item.path), ['browser/BrowserMedia.exe']);
});

test('通过实际 PowerShell 部署代码验证首次安装、重装、重启和回滚', async t => {
    const program = process.env.PWSH || (process.platform === 'win32' ? 'powershell.exe' : 'pwsh');
    try {
        const { stdout } = await promisify(execFile)(program, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy',
            'Bypass', '-File', path.join(__dirname, 'install-tests.ps1')], { timeout: 300000, windowsHide: true });
        assert.match(stdout, /VD\|progress\|87\|正在启动宿主并验证插件/);
        assert.match(stdout, /VD\|done/);
        assert.match(stdout, /VD\|reboot/);
        assert.match(stdout, /VD\|error\|原版安装已取消/);
        t.diagnostic(stdout.trim().split(/\r?\n/).pop());
    } catch (error) {
        if (error.code === 'ENOENT' && !process.env.PWSH && process.platform !== 'win32') {
            t.skip('本机没有 pwsh，设置 PWSH 或在 Windows 执行 npm run test:installer:windows');
            return;
        }
        throw error;
    }
});
