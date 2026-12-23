'use strict';

const { privateMaterial } = require('./private-material.cjs');
const crypto = require('node:crypto');
const net = require('node:net');

// TURN REST 凭证由专用共享密钥生成。每端用户名不同，不在用户名中放设备指纹或会话地址。
function turnIssuer(url, secretFile, clock = Date.now, tcpFallback = false) {
  if (tcpFallback && !url?.endsWith('?transport=udp')) throw new Error('invalid_turn_config');
  if (url === undefined && secretFile === undefined) return null;
  const match = /^turn:([a-z0-9.-]{1,253}):([0-9]{1,5})\?transport=(udp|tcp)$/i.exec(url ?? '');
  if (!secretFile || !match || Number(match[2]) < 1 || Number(match[2]) > 65535 ||
      (!net.isIPv4(match[1]) && (!match[1].includes('.') || !match[1].split('.').every(s => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(s))))) {
    throw new Error('invalid_turn_config');
  }
  function readSecret() {
    const bytes = privateMaterial(secretFile, 512, 'invalid_turn_secret');
    try {
      const key = bytes.toString('utf8').trim();
      if (!/^[a-zA-Z0-9_-]{32,256}$/.test(key)) throw new Error('invalid_turn_secret');
      return key;
    } finally { bytes.fill(0); }
  }
  readSecret();
  return (tcp = false, deadline = Infinity) => {
    if (tcp && !tcpFallback) throw new Error('turn_tcp_disabled');
    const now = Math.floor(clock() / 1000);
    const expiresAt = Math.min(now + 3600, deadline);
    // 原生端至少需要三十秒余量。不能为了满足客户端条件而延长配对授权。
    if (!Number.isSafeInteger(expiresAt) || expiresAt - now < 30) throw new Error('turn_expiring');
    const username = expiresAt + ':' + crypto.randomBytes(16).toString('hex');
    const credential = crypto.createHmac('sha1', readSecret()).update(username).digest('base64');
    const endpoint = tcp ? url.slice(0, -3) + 'tcp' : url;
    return { type: 'turn.ready', url: endpoint.toLowerCase(), tcpFallback: tcpFallback && !tcp, username, credential, expiresAt };
  };
}

module.exports = { turnIssuer };
