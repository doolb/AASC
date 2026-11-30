'use strict';
const fs = require('node:fs/promises');
const { execFile, spawn } = require('node:child_process');
const { promisify } = require('node:util');
const path = require('node:path');
const exec = promisify(execFile);
const DISPLAY_PATTERN = /^:[0-9]{1,4}(?:\.[0-9]{1,2})?$/;
let authorityMap = Object.freeze({});
const resolvedDisplays = new Map();
function configureAuthorities(raw) {
  resolvedDisplays.clear();
  if (!raw) { authorityMap = Object.freeze({}); return; }
  let map; try { map = JSON.parse(raw); } catch { throw new Error('AASC_XAUTHORITY_MAP 必须是 JSON 对象'); }
  if (!map || Array.isArray(map) || typeof map !== 'object') throw new Error('AASC_XAUTHORITY_MAP 必须是 JSON 对象');
  for (const [display, filename] of Object.entries(map)) {
    validateDisplay(display);
    if (typeof filename !== 'string' || !path.isAbsolute(filename) || filename.length > 4096) throw new Error('Xauthority 必须是绝对路径');
  }
  authorityMap = Object.freeze({ ...map });
}
function isSddmCandidate(filename) {
  return /^\/var\/run\/sddm\/xauth_[A-Za-z0-9]+$/.test(filename);
}
// SDDM 授权文件只由其所有者读取；仅将固定的采集及输入命令降权到 sddm，不复制 cookie。
function sddmCommand(auth, command, args) {
  if (!isSddmCandidate(auth)) throw new Error('SDDM 授权文件路径无效');
  return ['-n', '-u', 'sddm', '--', 'env', `XAUTHORITY=${auth}`, command, ...args];
}
async function sddmMonitors(display) {
  if (display.split('.')[0] !== ':0' || authorityMap[display] || authorityMap[':0']) return null;
  try {
    const found = await exec('sudo', ['-n', 'find', '/var/run/sddm/', '-maxdepth', '1', '-type', 'f', '-name', 'xauth_*', '-print'], { timeout: 4000, maxBuffer: 16384, env: displayEnvironment(display) });
    for (const auth of found.stdout.split('\n').filter(isSddmCandidate).slice(0, 16)) {
      try {
        const result = await exec('sudo', sddmCommand(auth, 'xrandr', ['--display', display, '--query']), { timeout: 4000, maxBuffer: 1024 * 1024, env: displayEnvironment(display) });
        return { auth, result };
      } catch { /* 授权可能属于另一个显示会话，继续尝试。 */ }
    }
  } catch { /* 未配置 sudo 或 SDDM 时，继续尝试当前用户授权。 */ }
  return null;
}
function displayEnvironment(display) {
  const env = { ...process.env };
  delete env.AASC_REMOTE_TOKEN;
  delete env.AASC_XAUTHORITY_MAP;
  const filename = authorityMap[display] || authorityMap[display.split('.')[0]];
  if (filename) env.XAUTHORITY = filename;
  return env;
}

function validateDisplay(display) {
  if (typeof display !== 'string' || !DISPLAY_PATTERN.test(display)) throw new Error('display 格式应为 :0 或 :0.0');
  return display;
}
async function displays() {
  const files = await fs.readdir('/tmp/.X11-unix');
  return files.filter(name => /^X\d{1,4}$/.test(name)).map(name => `:${name.slice(1)}`).sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
}
async function monitors(display) {
  validateDisplay(display);
  let result;
  const sddm = await sddmMonitors(display);
  try {
    result = sddm ? sddm.result : await exec('xrandr', ['--display', display, '--query'], { timeout: 4000, maxBuffer: 1024 * 1024, env: displayEnvironment(display) });
    if (sddm) resolvedDisplays.set(display, sddm.auth); else resolvedDisplays.delete(display);
  }
  catch (error) { throw new Error(`无法读取 ${display} 的显示器；请检查 XAUTHORITY 和 X11 权限`); }
  return result.stdout.split('\n').flatMap(line => {
    const match = /^(\S+) connected (?:primary )?(\d+)x(\d+)\+(-?\d+)\+(-?\d+)(?:\s|$)/.exec(line);
    if (!match) return [];
    const [, name, width, height, x, y] = match;
    const output = { name, width: Number(width), height: Number(height), x: Number(x), y: Number(y) };
    return output.width <= 16384 && output.height <= 16384 && output.x >= 0 && output.y >= 0 ? [output] : [];
  });
}
class JpegFrames {
  constructor(onFrame, maxSize = 16 * 1024 * 1024) { this.buffer = Buffer.alloc(0); this.onFrame = onFrame; this.maxSize = maxSize; }
  push(chunk) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    while (this.buffer.length) {
      const begin = this.buffer.indexOf(Buffer.from([0xff, 0xd8]));
      if (begin < 0) { this.buffer = this.buffer.subarray(Math.max(0, this.buffer.length - 1)); return; }
      if (begin) this.buffer = this.buffer.subarray(begin);
      const end = this.buffer.indexOf(Buffer.from([0xff, 0xd9]), 2);
      if (end < 0) { if (this.buffer.length > this.maxSize) throw new Error('JPEG 帧过大'); return; }
      if (end + 2 > this.maxSize) throw new Error('JPEG 帧过大');
      this.onFrame(this.buffer.subarray(0, end + 2));
      this.buffer = this.buffer.subarray(end + 2);
    }
  }
}
function waitForExit(child) {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise(resolve => {
    const timer = setTimeout(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); }, 2000);
    timer.unref();
    child.once('exit', () => { clearTimeout(timer); resolve(); });
    child.once('error', () => { clearTimeout(timer); resolve(); });
  });
}
function startCapture(display, monitor, encoder, quality, fps, callbacks) {
  validateDisplay(display);
  const args = ['-hide_banner', '-loglevel', 'error', '-nostdin'];
  if (encoder === 'gpu') {
    const device = process.env.AASC_VAAPI_DEVICE || '/dev/dri/renderD128';
    if (!/^\/dev\/dri\/renderD[0-9]+$/.test(device)) throw new Error('VA-API 设备应为 /dev/dri/renderD 数字节点');
    args.push('-init_hw_device', `vaapi=va:${device}`, '-filter_hw_device', 'va');
  }
  args.push('-f', 'x11grab', '-draw_mouse', '1', '-video_size', `${monitor.width}x${monitor.height}`, '-framerate', String(fps), '-i', `${display}+${monitor.x},${monitor.y}`, '-an');
  if (encoder === 'gpu') args.push('-vf', 'format=nv12,hwupload', '-c:v', 'mjpeg_vaapi', '-global_quality', String(101 - quality), '-jfif', '1');
  else args.push('-c:v', 'mjpeg', '-q:v', String(Math.max(2, Math.min(31, Math.round(31 - quality * 29 / 100)))));
  args.push('-f', 'image2pipe', 'pipe:1');
  const auth = resolvedDisplays.get(display);
  const child = spawn(auth ? 'sudo' : 'ffmpeg', auth ? sddmCommand(auth, 'ffmpeg', args) : args, { stdio: ['ignore', 'pipe', 'pipe'], env: displayEnvironment(display) });
  let stderr = '', stopped = false;
  const frames = new JpegFrames(callbacks.frame);
  child.stdout.on('data', data => { try { frames.push(data); } catch (error) { callbacks.error(error.message); child.kill(); } });
  child.stderr.on('data', data => { stderr = (stderr + data.toString()).slice(-2048); });
  child.on('error', error => callbacks.error(`无法启动 FFmpeg：${error.message}`));
  child.on('exit', (code, signal) => { if (!stopped) callbacks.error(`画面采集已结束：${stderr.trim() || `状态 ${code ?? signal}`}`); });
  return { stop() { if (!stopped) { stopped = true; child.kill('SIGTERM'); } return waitForExit(child); } };
}
function startInput(display, callbacks) {
  validateDisplay(display);
  const args = [path.join(__dirname, 'x11-input.py'), display];
  const auth = resolvedDisplays.get(display);
  const child = spawn(auth ? 'sudo' : 'python3', auth ? sddmCommand(auth, 'python3', args) : args, { stdio: ['pipe', 'pipe', 'pipe'], env: displayEnvironment(display) });
  let stderr = '', stopped = false, out = '';
  child.stderr.on('data', data => { stderr = (stderr + data.toString()).slice(-1024); });
  child.stdout.on('data', data => { out += data; if (out.includes('\n')) { if (out.includes('"ready": true')) callbacks.ready(); else callbacks.error('X11 输入初始化失败'); out = ''; } });
  child.on('error', error => callbacks.error(`无法启动 X11 输入：${error.message}`));
  child.on('exit', (code, signal) => { if (!stopped) callbacks.error(`X11 输入已结束：${stderr.trim() || `状态 ${code ?? signal}`}`); });
  child.stdin.on('error', () => {});
  return {
    send(event) {
      if (stopped || !child.stdin.writable || child.stdin.writableLength > 65536) throw new Error('输入连接不可用或拥塞');
      child.stdin.write(`${JSON.stringify(event)}\n`);
    },
    stop() {
      if (stopped) return waitForExit(child);
      stopped = true;
      if (child.stdin.writable) child.stdin.end('{"type":"release"}\n');
      // 等待 Python 处理 EOF 并释放输入；异常卡住时再发送可处理的 SIGTERM。
      const timer = setTimeout(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM'); }, 1500);
      timer.unref();
      return waitForExit(child).finally(() => clearTimeout(timer));
    }
  };
}
module.exports = { displays, monitors, validateDisplay, configureAuthorities, isSddmCandidate, JpegFrames, startCapture, startInput };
