'use strict';
// 真实桌面联调：仅接收并验证帧，不发送键盘或鼠标，图像只存在于内存。
const { once } = require('node:events');
const { spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const { WebSocket } = require('ws');
const backend = require('../x11');
const { createServer } = require('../server');

(async () => {
  backend.configureAuthorities(process.env.AASC_XAUTHORITY_MAP);
  const displays = (process.env.AASC_TEST_DISPLAYS || ':0,:1').split(',');
  const token = crypto.randomBytes(24).toString('hex');
  const server = createServer({ token });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  let ws;
  try {
    const response = await fetch(`${base}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token }) });
    if (!response.ok) throw new Error('本地登录失败');
    const cookie = response.headers.get('set-cookie').split(';')[0];
    ws = new WebSocket(base.replace('http:', 'ws:') + '/ws', { headers: { Cookie: cookie, Origin: base } });
    const queue = [];
    ws.on('message', (data, binary) => queue.push(binary ? Buffer.from(data) : JSON.parse(data)));
    await once(ws, 'open');
    for (let index = 0; index < displays.length; index++) {
      const display = displays[index];
      const targets = await (await fetch(`${base}/api/monitors?display=${encodeURIComponent(display)}`, { headers: { Cookie: cookie } })).json();
      if (!targets.monitors?.length) throw new Error(`无法枚举 ${display}：${targets.error || '没有显示器'}`);
      const monitor = targets.monitors[0];
      const encoder = index === 0 ? 'gpu' : 'cpu';
      queue.length = 0;
      ws.send(JSON.stringify({ type: 'start', display, monitor: monitor.name, encoder, quality: 75, fps: 5 }));
      const deadline = Date.now() + 20000;
      let ready = false, frame = null, started = false;
      while (Date.now() < deadline && !(ready && frame && started)) {
        const message = queue.shift();
        if (!message) { await new Promise(resolve => setTimeout(resolve, 20)); continue; }
        if (Buffer.isBuffer(message)) { if (started) frame = message; }
        else if (message.type === 'error') throw new Error(`${display}: ${message.message}`);
        else if (message.type === 'input-ready') ready = true;
        else if (message.type === 'started' && message.display === display) started = true;
      }
      if (!ready || !frame || !started) throw new Error(`${display} 等待画面或输入初始化超时`);
      const probe = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name,width,height', '-of', 'json', '-i', 'pipe:0'], { input: frame, timeout: 5000 });
      if (probe.status !== 0) throw new Error(`${display} 返回的 JPEG 无法解析`);
      const stream = JSON.parse(probe.stdout).streams[0];
      if (stream.codec_name !== 'mjpeg' || stream.width !== monitor.width || stream.height !== monitor.height) throw new Error(`${display} 图片尺寸或格式错误`);
      console.log(`PASS ${display} ${monitor.name}: ${stream.width}x${stream.height}, ${encoder}, XTest 已连接`);
    }
  } finally {
    if (ws) { ws.close(); await Promise.race([once(ws, 'close'), new Promise(resolve => setTimeout(resolve, 2000))]); ws.terminate(); }
    server.shutdown();
  }
})().catch(error => { console.error(error.message); process.exitCode = 1; });
