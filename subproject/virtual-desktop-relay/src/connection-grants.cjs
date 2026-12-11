'use strict';

const fs = require('node:fs');
const crypto = require('node:crypto');
const { fingerprint } = require('./directory.cjs');

// 独立签名密钥由管理员部署；不得复用 TLS 私钥或输出凭证内容。
function loadSigningKey(file) {
  if (!file) return null;
  const bytes = fs.readFileSync(file);
  if (bytes.length < 1 || bytes.length > 16384) throw new Error('invalid_grant_key');
  const key = crypto.createPrivateKey(bytes);
  if (key.asymmetricKeyType !== 'rsa' || key.asymmetricKeyDetails.modulusLength < 2048 || key.asymmetricKeyDetails.modulusLength > 4096) throw new Error('invalid_grant_key');
  return key;
}

function issueGrant(key, directory, controller, hostValue, challenge) {
  if (!key) throw new Error('grant_unavailable');
  let host;
  try { host = fingerprint(hostValue); } catch { throw new Error('access_denied'); }
  if (directory.devices.get(controller)?.role !== 'controller' || directory.devices.get(host)?.role !== 'host' || !directory.grants.has(`${controller}:${host}`)) throw new Error('access_denied');
  if (typeof challenge !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(challenge) || Buffer.from(challenge, 'base64url').length !== 32 || Buffer.from(challenge, 'base64url').toString('base64url') !== challenge) throw new Error('invalid_challenge');
  const now = Math.floor(Date.now() / 1000);
  const claims = { typ: 'aasc-original-grant-v1', sub: controller, aud: host, challenge, scope: 'original.control', iat: now, exp: now + 30 };
  const payload = Buffer.from(JSON.stringify(claims)).toString('base64url');
  const signature = crypto.sign('RSA-SHA256', Buffer.from(payload, 'ascii'), key).toString('base64url');
  return { token: `${payload}.${signature}`, expiresAt: claims.exp };
}

module.exports = { loadSigningKey, issueGrant };
