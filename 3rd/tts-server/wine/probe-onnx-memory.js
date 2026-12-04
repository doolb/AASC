const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const readline = require('readline');
const crypto = require('crypto');

const root = path.resolve(__dirname, '..');
const sourceBin = path.join(__dirname, 'bin');
const captureDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aasc-tts-onnx-'));
const runtimeName = 'Microsoft.CognitiveServices.Speech.extension.onnxruntime.dll';
const toWindowsPath = (p) => `Z:${path.resolve(p).replace(/\//g, '\\')}`;

// 实验使用独立目录，真实运行库通过改名加载，避免更改生产 worker 或共享 DLL。
for (const item of fs.readdirSync(sourceBin)) {
  const source = path.join(sourceBin, item);
  if (fs.statSync(source).isFile()) fs.symlinkSync(source, path.join(captureDir, item === runtimeName ? 'onnxruntime-original.dll' : item));
}
const output = path.join(captureDir, runtimeName);
const build = spawnSync('x86_64-w64-mingw32-gcc', ['-shared', '-O2', '-Wall', '-Wextra', '-o', output, path.join(__dirname, 'onnx-memory-proxy.c')], { encoding: 'utf8' });
if (build.status !== 0) throw new Error(`代理编译失败：${build.stderr || build.error}`);

// 复用已有服务配置，但不打印授权串，也不连接或停止现有服务。
const config = fs.readFileSync(path.join(root, 'tts-wine.js'), 'utf8');
const match = config.match(/const DEFAULT_LICENSE = '([^']+)'/);
if (!match) throw new Error('无法读取现有 Wine TTS 授权配置');
const worker = spawn('wine', [path.join(captureDir, 'worker_tts_windows.exe'), '--model', toWindowsPath(path.join(root, 'models', 'extracted')), '--license', match[1]], {
  cwd: captureDir,
  env: { ...process.env, WINEPREFIX: path.join(__dirname, 'runtime', 'prefix'), WINEARCH: 'win64', WINEDEBUG: '-all', AASC_ONNX_CAPTURE_DIR: toWindowsPath(captureDir) },
  stdio: ['pipe', 'pipe', 'pipe']
});
let finished = false;
let reported = false;
const configuredTimeout = Number(process.env.AASC_ONNX_TIMEOUT_MS);
const timeoutMs = Number.isFinite(configuredTimeout) && configuredTimeout >= 1000 ? configuredTimeout : 90000;
const timer = setTimeout(() => {
  console.error('诊断超时');
  worker.kill('SIGKILL');
  worker.stdin.destroy();
  worker.stdout.destroy();
  worker.stderr.destroy();
}, timeoutMs);
worker.stderr.on('data', (chunk) => process.stderr.write(chunk));
readline.createInterface({ input: worker.stdout }).on('line', (line) => {
  if (line === 'READY') {
    const text = Buffer.from('你好，这是微软语音合成测试。').toString('base64');
    const voice = Buffer.from('Microsoft Xiaoxiao').toString('base64');
    worker.stdin.write(`S\tprobe\t${text}\t${voice}\t0\n`);
  } else if (line.startsWith('S\tprobe\t')) {
    const fields = line.split('\t');
    finished = fields[2] === '1';
    const audio = finished ? Buffer.from(fields[3], 'base64') : Buffer.alloc(0);
    console.log(`合成${finished ? '成功' : '失败'}，音频字节：${audio.length}${finished ? `，SHA-256：${crypto.createHash('sha256').update(audio).digest('hex')}` : ''}`);
    if (!finished && fields[4]) console.error(Buffer.from(fields[4], 'base64').toString('utf8'));
    worker.stdin.end();
  }
});
function report(code) {
  if (reported) return;
  reported = true;
  clearTimeout(timer);
  const models = fs.readdirSync(captureDir).filter((item) => /^model-\d+\.bin$/.test(item));
  console.log(`诊断目录：${captureDir}\n捕获模型：${models.length} 个\nworker 退出码：${code}`);
  process.exitCode = finished && code === 0 && models.length > 0 ? 0 : 1;
}
worker.on('error', (error) => {
  console.error(`启动失败：${error.message}`);
  report(null);
});
worker.on('close', report);
