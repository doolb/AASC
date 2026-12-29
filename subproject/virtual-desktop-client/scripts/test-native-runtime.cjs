'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { verifyNativeRuntime } = require('./verify-native-runtime.cjs');

// 仅验证发行检查器的边界。真正的启动验证由最终 ZIP 在 Windows 上独立运行。
function sample(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-runtime-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const files = new Set();
  const write = (name, data) => {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(data ?? {}));
    files.add(name);
  };
  const target = '.NETCoreApp,Version=v10.0/win-x64';
  const core = 'Microsoft.NETCore.App';
  const desktop = 'Microsoft.WindowsDesktop.App';
  const pack = framework => 'runtimepack.' + framework + '.Runtime.win-x64/10.0.1';
  for (const [app, frameworks] of [['Client.Wpf', [core, desktop]], ['VDUpdater', [core]]]) {
    write(app + '.exe');
    write(app + '.dll');
    write(app + '.runtimeconfig.json', {
      runtimeOptions: { includedFrameworks: frameworks.map(name => ({ name, version: '10.0.1' })) }
    });
    const graph = {
      [pack(core)]: { runtime: { 'System.Private.CoreLib.dll': {} }, native: { 'coreclr.dll': {} } }
    };
    if (frameworks.includes(desktop))
      graph[pack(desktop)] = { runtime: { 'PresentationFramework.dll': {} }, native: { 'wpfgfx_cor3.dll': {} } };
    write(app + '.deps.json', {
      runtimeTarget: { name: target }, targets: { [target]: graph },
      libraries: Object.fromEntries(frameworks.map(name => [pack(name), { type: 'runtimepack' }]))
    });
  }
  for (const name of ['hostpolicy.dll', 'hostfxr.dll', 'coreclr.dll', 'System.Private.CoreLib.dll',
    'wpfgfx_cor3.dll', 'PresentationFramework.dll', 'OfficeTransport.exe', 'licenses/OfficeTransport-LICENSES.txt'])
    write(name);
  return { files, write, target, check: () => verifyNativeRuntime(root, Array.from(files, name => ({ path: name }))) };
}

test('两套自包含依赖图和办公传输文件完整', t => sample(t).check());
for (const app of ['Client.Wpf', 'VDUpdater']) {
  test(app + ' 的普通 build 依赖清单即使旁边存在共享运行时也被拒绝', t => {
    const { write, target, check } = sample(t);
    write(app + '.deps.json', { runtimeTarget: { name: target }, targets: { [target]: {} }, libraries: {} });
    assert.throws(check, /未声明完整运行时包/);
  });
}
for (const file of ['coreclr.dll', 'PresentationFramework.dll', 'OfficeTransport.exe', 'licenses/OfficeTransport-LICENSES.txt']) {
  test('包清单遗漏 ' + file + ' 时拒绝签发', t => {
    const { files, check } = sample(t);
    files.delete(file);
    assert.throws(check, /Windows 文件清单缺少/);
  });
}
