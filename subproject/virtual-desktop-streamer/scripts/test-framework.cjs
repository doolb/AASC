const { spawnSync } = require('node:child_process');
const path = require('node:path');

function run(command, args) {
  const result = spawnSync(command, args, { stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`命令失败，退出码 ${result.status}`);
}

try {
  if (process.platform !== 'win32') throw new Error('此检查要求 Windows .NET Framework 4.7.1+；Linux 请使用 npm test。');
  run('dotnet', ['build', 'examples/DiagnosticPlugin/DiagnosticPlugin.csproj', '-c', 'Release']);
  run('dotnet', ['build', 'plugins/PluginDashboard/PluginDashboard.csproj', '-c', 'Release']);
  run('dotnet', ['build', 'plugins/RemoteGamepad/RemoteGamepad.csproj', '-c', 'Release']);
  run('dotnet', ['build', 'tests/FrameworkSmoke/FrameworkSmoke.csproj', '-c', 'Release']);
  run(path.resolve('tests/FrameworkSmoke/bin/Release/net471/FrameworkSmoke.exe'),
    [path.resolve('examples/DiagnosticPlugin/bin/Release/net471/Aasc.Streamer.Example.Diagnostics.dll'),
      path.resolve('plugins/PluginDashboard/bin/Release/net471/Aasc.Streamer.Plugin.Dashboard.dll'),
      path.resolve('plugins/RemoteGamepad/bin/Release/net471/Aasc.Streamer.Plugin.RemoteGamepad.dll')]);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
