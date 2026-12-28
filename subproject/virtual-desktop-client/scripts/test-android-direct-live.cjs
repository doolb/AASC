'use strict';

const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { readlink } = require('node:fs/promises');
const { isIPv4 } = require('node:net');
const { basename } = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { promisify } = require('node:util');
const run = promisify(execFile);
const [serial = '', host, length = '30', requireSound] = process.argv.slice(2);
const [phone] = serial.split(':');
const seconds = Number(length);

// 仅观察用户已开启的真实会话。不能清日志、启动活动、读取账号或代替用户向设备发送按键。
async function shell(command) {
  const { stdout } = await run('adb', ['-s', serial, 'shell', command], { timeout: 10000, maxBuffer: 1024 * 1024 });
  return stdout.trim();
}

async function sockets() {
  const { stdout } = await run('ss', ['-Htnp'], { timeout: 5000, maxBuffer: 4 * 1024 * 1024 });
  const result = [];
  const address = field => field.replace(/^\[::ffff:/, '').replace(/\]$/, '');
  for (const line of stdout.split('\n')) {
    const row = line.match(/^ESTAB\s+\d+\s+\d+\s+(\S+):(388[1234]0)\s+(\S+):(\d+)\s+.*?pid=(\d+)/);
    if (row && address(row[1]) === host && address(row[3]) === phone)
      result.push({ port: Number(row[2]), clientPort: Number(row[4]), pid: Number(row[5]) });
  }
  result.sort((a, b) => a.port - b.port);
  assert.deepEqual(result.map(item => item.port), [38810, 38820, 38830, 38840], '四条原协议连接未同时建立');
  assert.equal(new Set(result.map(item => item.pid)).size, 1, '宿主 PID 不一致');
  assert.equal(basename(await readlink('/proc/' + result[0].pid + '/exe')), 'LinuxUnifiedHost');
  return result;
}

async function surface() {
  // 标记为待呈现的占位时间不能参与帧率估算。只查询当前客户端的 SurfaceView。
  const raw = await shell('layer=$(dumpsys SurfaceFlinger --list | grep "^SurfaceView .*com.aasc.virtualdesktopclient/" | head -1); ' +
    'test -n "$layer" && dumpsys SurfaceFlinger --latency "$layer"');
  const shown = raw.split(/\r?\n/).slice(1).map(line => Number(line.trim().split(/\s+/)[1]))
    .filter(value => value > 0 && value < 9e18);
  assert.ok(shown.length >= 10 && shown.at(-1) > shown[0], 'SurfaceFlinger 未提供有效呈现样本');
  return { samples: shown.length, lastNs: shown.at(-1), fps: +((shown.length - 1) * 1e9 / (shown.at(-1) - shown[0])).toFixed(2) };
}

async function observe() {
  // 同一份系统快照核对活动和所属进程，避免把命令行同名的瞬时子进程当成另一份播放器。
  // 仅返回当前包的活动记录，不抓取页面正文、账号、其他应用或 Intent 参数。
  const state = await shell('dumpsys activity activities | grep -E "(mResumedActivity|topResumedActivity|app=ProcessRecord).*com.aasc.virtualdesktopclient/" || true');
  const foreground = state.match(/(?:mResumedActivity|topResumedActivity)[:=]\s*ActivityRecord\{(\S+)\s+u\d+ com\.aasc\.virtualdesktopclient\/\S*MainActivity\b/);
  assert.ok(foreground, '播放器离开前台，请恢复全屏后重新采样');
  const pids = new Set([...state.matchAll(/app=ProcessRecord\{\S+ (\d+):com\.aasc\.virtualdesktopclient\//g)].map(m => m[1]));
  assert.equal(pids.size, 1, '客户端活动进程不存在或不唯一');
  const [pid] = pids;
  const links = await sockets();
  const raw = await shell('logcat -d -v raw --pid=' + pid + ' -s VDClient:I | grep -E "^(audio-playback|video-arrival) " | tail -8');
  const v = [...raw.matchAll(/video-arrival frames=(\d+) slices=\d+ elapsedSeconds=([\d.]+)/g)].at(-1);
  const a = [...raw.matchAll(/audio-playback bytes=(\d+) nonSilentBlocks=(\d+) head=(\d+) underruns=(\d+) skipped=(\d+) maxGapMs=(\d+)/g)].at(-1);
  assert.ok(v && a, '请在新版客户端播放 5 秒后开始，确认音视频日志可读');
  return { pid: Number(pid), activity: foreground[1], links, video: +v[1], elapsed: +v[2], pcm: +a[1], nonSilent: +a[2], head: +a[3],
    underruns: +a[4], skipped: +a[5], maxGapMs: +a[6] };
}

async function main() {
  assert.ok(isIPv4(phone) && /^[\d.]+:\d+$/.test(serial) && isIPv4(host) &&
    Number.isInteger(seconds) && seconds >= 25 && seconds <= 3600 &&
    (!requireSound || requireSound === '--require-sound'),
  '用法 npm run test:android:direct-live -- 手机IP:ADB端口 宿主IP 秒数 [--require-sound]');
  const first = await observe();
  const before = await surface();
  const start = performance.now();
  let previous = first;
  let samples = 1;
  let videoAt = start;
  let audioAt = start;
  do {
    await delay(Math.min(3500, Math.max(0, seconds * 1000 - (performance.now() - start))));
    const current = await observe();
    samples++;
    assert.equal(current.pid, first.pid, '手机应用重新启动');
    assert.equal(current.activity, first.activity, '播放器活动已被替换');
    assert.deepEqual(current.links, first.links, '原协议连接已被替换');
    for (const key of ['video', 'elapsed', 'pcm', 'head', 'nonSilent', 'underruns', 'skipped', 'maxGapMs'])
      assert.ok(current[key] >= previous[key], '会话统计回退 ' + key);
    const now = performance.now();
    if (current.video > previous.video) videoAt = now;
    if (current.pcm > previous.pcm && current.head > previous.head) audioAt = now;
    // 视频每 5 秒、音频每 15 秒报告一次，允许两次采集轮询的调度偏差。
    assert.ok(now - videoAt < 14000 && now - audioAt < 26000, '视频或音频停止推进');
    previous = current;
  } while (performance.now() - start < seconds * 1000);
  const elapsed = previous.elapsed - first.elapsed;
  const after = await surface();
  assert.ok(elapsed > 0 && after.lastNs > before.lastNs && previous.video > first.video, '无可验证的新画面');
  assert.ok(previous.pcm > first.pcm && previous.head > first.head, '未观察到播放头推进');
  const nonSilent = previous.nonSilent - first.nonSilent;
  if (requireSound) assert.ok(nonSilent > 0, '未观察到新的非静音播放块');
  // 每个采样帧含左右声道各两个字节。播放头只表示 AudioTrack 已消费的帧。
  const queueMs = sample => +((sample.pcm / 4 - sample.head) / 48).toFixed(2);
  console.log(JSON.stringify({ seconds: +((performance.now() - start) / 1000).toFixed(2),
    samples, androidPid: first.pid, hostPid: first.links[0].pid,
    ports: first.links.map(link => link.port), clientPorts: first.links.map(link => link.clientPort),
    frames: previous.video - first.video, videoSeconds: +elapsed.toFixed(3),
    arrivalFps: +((previous.video - first.video) / elapsed).toFixed(2),
    surfaceFps: [before.fps, after.fps], surfaceSamples: [before.samples, after.samples],
    pcmBytes: previous.pcm - first.pcm, headFrames: previous.head - first.head,
    audioQueueMs: [queueMs(first), queueMs(previous)], sessionMaxAudioGapMs: previous.maxGapMs,
    nonSilentBlocks: nonSilent, underruns: previous.underruns - first.underruns, skippedBytes: previous.skipped - first.skipped,
    totalUnderruns: previous.underruns, totalSkippedBytes: previous.skipped }));
}

main().catch(error => {
  // adb 错误附带原始设备输出。遇到进程消失或锁屏时只报告检查环节和状态码。
  console.error(error.code === 'ERR_ASSERTION' ? error.message : '无法读取当前设备或宿主会话 ' + (error.code ?? error.name));
  process.exitCode = 1;
});
