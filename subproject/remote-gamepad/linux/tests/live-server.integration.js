'use strict';
// 针对运行中的服务做只读画面检查，不输出令牌、cookie 或图像内容。
const fs = require('node:fs');
const { once } = require('node:events');
const { WebSocket } = require('ws');
(async () => {
  const base = process.env.AASC_TEST_URL || 'http://127.0.0.1:26800';
  const token = fs.readFileSync(process.env.AASC_TEST_TOKEN_FILE, 'utf8').trim();
  const login = await fetch(`${base}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token }) });
  if (!login.ok) throw new Error(`登录失败：${login.status}`);
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const result = await fetch(`${base}/api/monitors?display=%3A0`, { headers: { cookie } });
  const data = await result.json();
  if (!result.ok || !data.monitors?.length) throw new Error(`无法读取 :0：${data.error || '没有显示器'}`);
  const ws = new WebSocket(base.replace(/^http/, 'ws') + '/ws', { headers: { cookie, origin: base } });
  try {
    const first = new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('等待输入或画面超时')), 20000);
      let ready = false, image = false;
      ws.on('error', reject);
      ws.on('message', (bytes, binary) => {
        if (binary) image = bytes.length > 4 && bytes[0] === 255 && bytes[1] === 216 && bytes[bytes.length - 2] === 255 && bytes[bytes.length - 1] === 217;
        else { const message = JSON.parse(bytes.toString()); if (message.type === 'error') reject(new Error(message.message)); if (message.type === 'input-ready') ready = true; }
        if (ready && image) { clearTimeout(timeout); resolve(); }
      });
    });
    await once(ws, 'open');
    ws.send(JSON.stringify({ type: 'start', display: ':0', monitor: data.monitors[0].name, encoder: 'gpu', quality: 75, fps: 5 }));
    await first;
    console.log('PASS 运行中的服务：令牌登录、SDDM 原授权、GPU JPEG 和 XTest 初始化');
  } finally { ws.close(); await Promise.race([once(ws, 'close').catch(() => {}), new Promise(resolve => setTimeout(resolve, 2000))]); ws.terminate(); }
})().catch(error => { console.error(error.message); process.exitCode = 1; });
