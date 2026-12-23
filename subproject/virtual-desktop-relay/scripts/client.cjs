'use strict';

const fs = require('node:fs');
const WebSocket = require('ws');

function options(argv) {
  const result = {};
  for (let i = 0; i < argv.length; i += 2) {
    if (!['--url', '--ca', '--cert', '--key'].includes(argv[i]) || argv[i + 1] === undefined) throw new Error('invalid_arguments');
    result[argv[i].slice(2)] = argv[i + 1];
  }
  // 公网标准 CA 证书可省略 --ca；自签证书继续通过 --ca 指定服务端证书。
  if (!result.url || !result.cert || !result.key || new URL(result.url).protocol !== 'wss:') throw new Error('invalid_arguments');
  return result;
}

(async () => {
  const config = options(process.argv.slice(2));
  let input = '';
  for await (const chunk of process.stdin) {
    input += chunk;
    if (input.length > 16384) throw new Error('message_too_large');
  }
  const message = JSON.parse(input);
  if (typeof message.type !== 'string') throw new Error('invalid_message');
  message.id ??= 'cli';
  const tlsOptions = {
    cert: fs.readFileSync(config.cert),
    key: fs.readFileSync(config.key),
    handshakeTimeout: 5000,
    ...(config.ca ? { ca: fs.readFileSync(config.ca) } : {})
  };
  const socket = new WebSocket(config.url, tlsOptions);
  const timer = setTimeout(() => socket.terminate(), 10000);
  socket.on('open', () => socket.send(JSON.stringify(message)));
  socket.on('message', (data) => {
    const reply = JSON.parse(data.toString());
    if (reply.type === 'device.error') process.exitCode = 1;
    process.stdout.write(`${data}\n`); socket.close();
  });
  socket.on('error', (error) => { process.stderr.write(`连接失败：${error.message}\n`); process.exitCode = 1; });
  socket.on('close', () => clearTimeout(timer));
})().catch((error) => { process.stderr.write(`执行失败：${error.message}\n`); process.exitCode = 1; });
