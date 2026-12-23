'use strict';

const { privateMaterial } = require('./private-material.cjs');
const crypto = require('node:crypto');
const { fingerprint } = require('./directory.cjs');

// 独立签名密钥由管理员部署；不得复用 TLS 私钥或输出凭证内容。
function signingProvider(file, certificate) {
  if (!file) return null;
  const transport = certificate ? new crypto.X509Certificate(certificate).publicKey : null;
  let digest, key;
  const current = () => {
    const bytes = privateMaterial(file, 16384, 'invalid_grant_key');
    try {
      const hash = crypto.createHash('sha256').update(bytes).digest('hex');
      if (hash === digest) return key;
      const next = crypto.createPrivateKey(bytes);
      if (next.asymmetricKeyType !== 'rsa' || next.asymmetricKeyDetails.modulusLength < 2048 ||
          next.asymmetricKeyDetails.modulusLength > 4096 ||
          (transport && transport.equals(crypto.createPublicKey(next)))) throw new Error('invalid_grant_key');
      key = next;
      digest = hash;
      return key;
    } catch {
      throw new Error('invalid_grant_key');
    } finally {
      bytes.fill(0);
    }
  };
  current();
  return current;
}

function loadSigningKey(file) {
  return signingProvider(file)?.() ?? null;
}

function issueGrant(key, directory, controller, hostValue, challenge, purpose = 'original.control') {
  if (!key) throw new Error('grant_unavailable');
  if (purpose === undefined) purpose = 'original.control';
  if (purpose !== 'original.control' && purpose !== 'plugin.session') throw new Error('invalid_permission');
  let host;
  try { host = fingerprint(hostValue); } catch { throw new Error('access_denied'); }
  const permission = directory.activeGrant(controller, host);
  if (purpose === 'original.control') {
    if (permission?.access !== 'original.control') throw new Error('access_denied');
  } else {
    if (!Array.isArray(permission?.scopes) || permission.scopes.length === 0) throw new Error('access_denied');
  }
  if (typeof challenge !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(challenge) || Buffer.from(challenge, 'base64url').length !== 32 || Buffer.from(challenge, 'base64url').toString('base64url') !== challenge) throw new Error('invalid_challenge');
  // 单次签发时重新取得当前私钥，配置损坏只能拒绝，不能继续用旧密钥。
  if (typeof key === 'function') {
    try { key = key(); } catch { throw new Error('grant_unavailable'); }
  }
  const now = Math.floor(Date.now() / 1000);
  const exp = Math.min(now + 30, permission.expiresAt ?? Infinity);
  if (exp <= now) throw new Error('access_denied');
  const claims = purpose === 'original.control'
    ? { typ: 'aasc-original-grant-v1', sub: controller, aud: host, challenge, scope: 'original.control', iat: now, exp }
    : { typ: 'aasc-plugin-grant-v1', sub: controller, aud: host, challenge, scope: 'plugin.session', scopes: [...permission.scopes], iat: now, exp };
  const payload = Buffer.from(JSON.stringify(claims)).toString('base64url');
  const signature = crypto.sign('RSA-SHA256', Buffer.from(payload, 'ascii'), key).toString('base64url');
  return {
    token: `${payload}.${signature}`,
    expiresAt: claims.exp,
    ...(purpose === 'plugin.session' ? { scopes: [...permission.scopes] } : {})
  };
}

module.exports = { signingProvider, loadSigningKey, issueGrant };
