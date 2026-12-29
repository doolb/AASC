'use strict';

// 自包含发布需要两套依赖图。仅检查 coreclr.dll 是否存在无法发现普通 build
// 留下的 Client.Wpf.deps.json，更新器带来的共享运行时文件会掩盖这个问题。
const fs = require('node:fs');
const path = require('node:path');

function verifyNativeRuntime(root, files) {
  const entries = new Set(files.map(item => item.path));
  function required(name) {
    if (!entries.has(name) || path.isAbsolute(name) || /(^|[\\/])\.\.([\\/]|$)/.test(name))
      throw new Error('Windows 文件清单缺少或包含非法路径 ' + name);
    const file = path.join(root, name);
    const info = fs.lstatSync(file);
    if (!info.isFile() || info.size === 0) throw new Error('Windows 运行时文件无效 ' + name);
    return file;
  }
  const read = name => JSON.parse(fs.readFileSync(required(name), 'utf8'));
  const frameworks = {
    'Microsoft.NETCore.App': ['System.Private.CoreLib.dll', 'coreclr.dll'],
    'Microsoft.WindowsDesktop.App': ['PresentationFramework.dll', 'wpfgfx_cor3.dll']
  };
  const applications = [
    ['Client.Wpf', Object.keys(frameworks)],
    ['VDUpdater', ['Microsoft.NETCore.App']]
  ];
  for (const [app, expected] of applications) {
    required(app + '.exe');
    required(app + '.dll');
    const runtime = read(app + '.runtimeconfig.json').runtimeOptions;
    const deps = read(app + '.deps.json');
    const name = deps.runtimeTarget?.name;
    const target = deps.targets?.[name];
    if (!name?.endsWith('/win-x64') || !target || !Array.isArray(runtime?.includedFrameworks))
      throw new Error(app + ' 必须使用 win-x64 自包含发布');
    for (const framework of expected) {
      const version = runtime.includedFrameworks.find(item => item.name === framework)?.version;
      const key = 'runtimepack.' + framework + '.Runtime.win-x64/' + version;
      const pack = target[key];
      const [managed, native] = frameworks[framework];
      if (!version || !deps.libraries?.[key] || !pack?.runtime?.[managed] || !pack?.native?.[native])
        throw new Error(app + '.deps.json 未声明完整运行时包 ' + key);
      // 校验清单中实际会签发的文件，防止发布机目录里有库、下载包却漏掉。
      for (const kind of ['runtime', 'native', 'resources'])
        for (const file of Object.keys(pack[kind] || {})) required(file);
    }
  }
  for (const file of ['hostfxr.dll', 'hostpolicy.dll', 'OfficeTransport.exe', 'licenses/OfficeTransport-LICENSES.txt'])
    required(file);
}

module.exports = { verifyNativeRuntime };
