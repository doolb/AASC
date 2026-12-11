'use strict';

const fs = require('node:fs');
const WebSocket = require('ws');

// 独立宿主代理仅报告内网地址，不代理任何控制命令，也不持有旧插件令牌。
function startAgent(config) {
  if (new URL(config.url).protocol !== 'wss:') throw new Error('invalid_url');
  let socket;
  let timer;
  let stopped = false;
  let delay = 1000;
  const connect = () => {
    if (stopped) return;
    socket = new WebSocket(config.url, {
      ca: fs.readFileSync(config.ca), cert: fs.readFileSync(config.cert), key: fs.readFileSync(config.key), handshakeTimeout: 5000
    });
    socket.on('open', () => {
      delay = 1000;
      socket.send(JSON.stringify({ type: 'device.presence', id: 'presence', address: config.address, port: config.port }));
    });
    socket.on('message', (data) => {
      try {
        const reply = JSON.parse(data.toString());
        if (reply.type === 'device.error') process.stderr.write(`设备登记失败：${reply.error}\n`);
      } catch { socket.close(1008, 'invalid_response'); }
    });
    socket.on('error', () => {});
    socket.on('close', () => {
      if (stopped) return;
      timer = setTimeout(connect, delay);
      delay = Math.min(delay * 2, 30000);
    });
  };
  connect();
  return () => { stopped = true; clearTimeout(timer); socket?.terminate(); };
}

if (require.main === module) {
  try {
    const args = {};
    const argv = process.argv.slice(2);
    for (let i = 0; i < argv.length; i += 2) {
      if (!['--url', '--ca', '--cert', '--key', '--address', '--port'].includes(argv[i]) || argv[i + 1] === undefined) throw new Error('invalid_arguments');
      args[argv[i].slice(2)] = argv[i + 1];
    }
    if (!args.url || !args.ca || !args.cert || !args.key || !args.address || !Number.isInteger(Number(args.port))) throw new Error('invalid_arguments');
    const stop = startAgent({ ...args, port: Number(args.port) });
    process.on('SIGINT', stop); process.on('SIGTERM', stop);
  } catch (error) { process.stderr.write(`启动失败：${error.message}\n`); process.exitCode = 1; }
}

module.exports = { startAgent };
