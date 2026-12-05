const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

// 在 Windows 交互桌面测试生产播放器的原窗口处理链。
function parse(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index += 2) {
    if (!argv[index].startsWith('--') || !argv[index + 1]) throw new Error('参数：--exe 路径 --clip 路径 [--output 目录] [--mode all|off|ls1|fg|combined|fg60|target30|fgburst|targetswitch|lowswitch|fixedx2|gapchange|low1|low2|low5|low10|low15|low20|low24]');
    options[argv[index].slice(2)] = argv[index + 1];
  }
  return options;
}
async function run(executable, args) {
  const child = spawn(executable, args, { windowsHide: false, stdio: 'ignore' });
  const timer = setTimeout(() => {
    if (child.pid) spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).once('error', () => child.kill());
  }, 60000);
  try {
    await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('exit', code => code === 0 ? resolve() : reject(new Error(`探针退出码 ${code}`)));
    });
  } finally { clearTimeout(timer); }
}
async function main() {
  if (process.platform !== 'win32') throw new Error('必须在 Windows 的交互桌面会话运行');
  const options = parse(process.argv.slice(2));
  for (const name of ['exe', 'clip']) if (!options[name] || !fs.statSync(options[name]).isFile()) throw new Error(`缺少文件 --${name}`);
  const resources = path.join(path.dirname(path.resolve(options.exe)), 'shaders', 'lsfg');
  if (!fs.existsSync(resources) || !fs.statSync(resources).isDirectory()) throw new Error('客户端程序目录缺少 shaders/lsfg');
  const output = path.resolve(options.output || 'artifacts/enhancement-test');
  fs.mkdirSync(output, { recursive: true });
  const modes = options.mode && options.mode !== 'all' ? [options.mode] : ['ls1', 'fg', 'combined'];
  const reports = [];
  for (const mode of modes) {
    if (!['off', 'ls1', 'fg', 'combined', 'fg60', 'target30', 'fgburst', 'targetswitch', 'lowswitch', 'fixedx2', 'gapchange', 'low1', 'low2', 'low5', 'low10', 'low15', 'low20', 'low24'].includes(mode)) throw new Error('未知模式 ' + mode);
    const report = path.join(output, mode + '-report.json');
    // 只移除本次测试的同名报告，避免旧结果被误认作成功。
    if (fs.existsSync(report)) fs.unlinkSync(report);
    const seconds = mode === 'low1' ? '20' : mode === 'low2' ? '16' : '12';
    await run(path.resolve(options.exe), ['--inwindow-enhancement-probe', path.resolve(options.clip), resources, report, seconds, mode]);
    const result = JSON.parse(fs.readFileSync(report, 'utf8'));
    reports.push(result);
    console.log(JSON.stringify(result));
    if (!result.passed) throw new Error(mode + ' 原窗口处理或停止恢复测试失败');
    if (!result.smooth) throw new Error(mode + ' 播放流畅性未达标，请检查丢帧和呈现间隔');
  }
  fs.writeFileSync(path.join(output, 'summary.json'), JSON.stringify({ reports, displayFpsVerified: false }, null, 2));
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
