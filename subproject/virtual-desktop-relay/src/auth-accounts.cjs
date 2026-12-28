'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const readline = require('node:readline');
const { privateMaterial } = require('./private-material.cjs');
const { renderQrTerminal } = require('./qr-terminal.cjs');

// RFC 4648 Base32 字符表，供 RFC 6238 TOTP 密钥编码与解码（零外部依赖，兼容 Node 18.20+）。
const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const SCRYPT_PARAMS = { N: 16384, r: 8, p: 1 };
const DUMMY_SALT = Buffer.alloc(16, 0x5a);
crypto.scryptSync('dummy-password-for-timing', DUMMY_SALT, 64, SCRYPT_PARAMS);

function accountName(value) {
  if (typeof value !== 'string' || !/^[a-z0-9][a-z0-9_-]{1,31}$/.test(value)) {
    throw new Error('invalid_account');
  }
  return value;
}

function base32Encode(buffer) {
  let bits = 0;
  let value = 0;
  let output = '';
  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return output;
}

function base32Decode(text) {
  if (typeof text !== 'string') throw new Error('invalid_totp_secret');
  const clean = text.replace(/[\s=-]+/g, '').toUpperCase();
  if (clean.length < 16 || clean.length > 128) throw new Error('invalid_totp_secret');
  let bits = 0;
  let value = 0;
  const bytes = [];
  for (const ch of clean) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx < 0) throw new Error('invalid_totp_secret');
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

function generateTotpSecret() {
  return base32Encode(crypto.randomBytes(20));
}

// RFC 6238 / RFC 4226 TOTP（HMAC-SHA1，6 位数字，30 秒步长）。
function totpCode(secretBase32, nowMs = Date.now(), stepOffset = 0, periodSeconds = 30) {
  const key = base32Decode(secretBase32);
  const counter = Math.floor(nowMs / 1000 / periodSeconds) + stepOffset;
  if (!Number.isSafeInteger(counter) || counter < 0) throw new Error('invalid_time');
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter), 0);
  const digest = crypto.createHmac('sha1', key).update(msg).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  const binary = ((digest[offset] & 0x7f) << 24) |
    ((digest[offset + 1] & 0xff) << 16) |
    ((digest[offset + 2] & 0xff) << 8) |
    (digest[offset + 3] & 0xff);
  return String(binary % 1000000).padStart(6, '0');
}

function totpUri(account, secretBase32, issuer = 'AASC-Relay') {
  const safeAccount = accountName(account);
  const safeIssuer = String(issuer || 'AASC-Relay').trim().slice(0, 48) || 'AASC-Relay';
  const label = `${encodeURIComponent(safeIssuer)}:${encodeURIComponent(safeAccount)}`;
  return `otpauth://totp/${label}?secret=${secretBase32}&issuer=${encodeURIComponent(safeIssuer)}&algorithm=SHA1&digits=6&period=30`;
}

function validatePasswordPolicy(password) {
  if (typeof password !== 'string' || password.length < 10 || password.length > 128) {
    throw new Error('weak_password');
  }
}

function hashPassword(password) {
  validatePasswordPolicy(password);
  const salt = crypto.randomBytes(16);
  const derived = crypto.scryptSync(password, salt, 64, SCRYPT_PARAMS);
  return { salt: salt.toString('hex'), hash: derived.toString('hex') };
}

function scryptAsync(password, salt, keylen, options) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, keylen, options, (err, derived) => {
      if (err) reject(err);
      else resolve(derived);
    });
  });
}

async function verifyPasswordHashAsync(password, record) {
  if (typeof password !== 'string' || password.length === 0 || password.length > 128) {
    await scryptAsync('invalid', DUMMY_SALT, 64, SCRYPT_PARAMS);
    return false;
  }
  if (!record || typeof record.salt !== 'string' || typeof record.hash !== 'string') {
    await scryptAsync(password, DUMMY_SALT, 64, SCRYPT_PARAMS);
    return false;
  }
  const salt = Buffer.from(record.salt, 'hex');
  const expected = Buffer.from(record.hash, 'hex');
  if (salt.length !== 16 || expected.length !== 64) {
    await scryptAsync(password, DUMMY_SALT, 64, SCRYPT_PARAMS);
    return false;
  }
  const actual = await scryptAsync(password, salt, 64, SCRYPT_PARAMS);
  return crypto.timingSafeEqual(actual, expected);
}

function verifyPasswordHash(password, record) {
  if (typeof password !== 'string' || password.length === 0 || password.length > 128) {
    crypto.scryptSync('invalid', DUMMY_SALT, 64, SCRYPT_PARAMS);
    return false;
  }
  if (!record || typeof record.salt !== 'string' || typeof record.hash !== 'string') {
    crypto.scryptSync(password, DUMMY_SALT, 64, SCRYPT_PARAMS);
    return false;
  }
  const salt = Buffer.from(record.salt, 'hex');
  const expected = Buffer.from(record.hash, 'hex');
  if (salt.length !== 16 || expected.length !== 64) {
    crypto.scryptSync(password, DUMMY_SALT, 64, SCRYPT_PARAMS);
    return false;
  }
  const actual = crypto.scryptSync(password, salt, 64, SCRYPT_PARAMS);
  return crypto.timingSafeEqual(actual, expected);
}

function hashRecoveryCode(code) {
  return crypto.createHash('sha256').update(code, 'utf8').digest('hex');
}

function generateRecoveryCodes(count = 8) {
  const codes = [];
  const hashes = [];
  for (let i = 0; i < count; i++) {
    const raw = crypto.randomBytes(6).toString('hex');
    const formatted = `${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}`;
    codes.push(formatted);
    hashes.push(hashRecoveryCode(formatted));
  }
  return { codes, hashes };
}

function normalizeRecoveryInput(value) {
  if (typeof value !== 'string') return null;
  const clean = value.trim().toLowerCase();
  return /^[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}$/.test(clean) ? clean : null;
}

// 多账号 2FA 凭据存储：仅允许通过本机 CLI 绑定与管理，运行期只做验密、重放防重与一次性恢复码核销。
class AccountStore {
  constructor(file, clock = () => Date.now()) {
    this.file = path.resolve(file);
    this.tokensFile = path.join(path.dirname(this.file), 'enroll-tokens.json');
    this.invitesFile = path.join(path.dirname(this.file), 'register-invites.json');
    this.clock = clock;
    this.accounts = new Map();
    this.digest = null;
    this.usedTotp = new Map();
    // IP 失败表与账号锁定表严格隔离，避免高并发多 IP 刷接口触发淘汰时清空目标账号 15 分钟锁定。
    this.ipFailures = new Map();
    this.acctFailures = new Map();
    this.queue = Promise.resolve();
    this.listeners = new Set();
  }

  loadSync() {
    const bytes = privateMaterial(this.file, 262144, 'invalid_auth_accounts');
    try {
      const nextDigest = crypto.createHash('sha256').update(bytes).digest('hex');
      if (nextDigest === this.digest) return false;
      const parsed = JSON.parse(bytes.toString('utf8'));
      if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.accounts)) {
        throw new Error('invalid_auth_accounts');
      }
      const next = new Map();
      for (const item of parsed.accounts) {
        const id = accountName(item?.account);
        if (next.has(id) || typeof item.enabled !== 'boolean') throw new Error('invalid_auth_accounts');
        const role = item.role === undefined ? 'user' : item.role;
        if (role !== 'admin' && role !== 'user') throw new Error('invalid_auth_accounts');
        if (!item.password || !/^[0-9a-f]{32}$/.test(item.password.salt) || !/^[0-9a-f]{128}$/.test(item.password.hash)) {
          throw new Error('invalid_auth_accounts');
        }
        base32Decode(item.totpSecret);
        if (!Array.isArray(item.recoveryHashes) || item.recoveryHashes.length > 16 ||
            item.recoveryHashes.some(h => typeof h !== 'string' || !/^[0-9a-f]{64}$/.test(h))) {
          throw new Error('invalid_auth_accounts');
        }
        next.set(id, {
          account: id,
          role,
          enabled: item.enabled,
          password: { salt: item.password.salt, hash: item.password.hash },
          totpSecret: item.totpSecret,
          recoveryHashes: [...item.recoveryHashes],
          updatedAt: Number.isSafeInteger(item.updatedAt) ? item.updatedAt : 0
        });
      }
      this.accounts = next;
      this.digest = nextDigest;
      return true;
    } catch {
      throw new Error('invalid_auth_accounts');
    } finally {
      bytes.fill(0);
    }
  }

  refresh() {
    try {
      const changed = this.loadSync();
      if (changed) {
        for (const listener of this.listeners) listener();
      }
      return true;
    } catch {
      return false;
    }
  }

  onChange(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  isEnabled(account) {
    if (typeof account !== 'string') return false;
    this.refresh();
    return this.accounts.get(account)?.enabled === true;
  }

  roleOf(account) {
    if (typeof account !== 'string') return null;
    this.refresh();
    return this.accounts.get(account)?.role ?? null;
  }

  isAdmin(account) {
    if (typeof account !== 'string') return false;
    if (!this.refresh()) return false;
    const rec = this.accounts.get(account);
    return Boolean(rec && rec.enabled === true && rec.role === 'admin');
  }

  async persist(map) {
    await fsp.mkdir(path.dirname(this.file), { recursive: true, mode: 0o700 });
    const tmp = `${this.file}.${crypto.randomBytes(8).toString('hex')}.tmp`;
    const payload = JSON.stringify({ version: 1, accounts: [...map.values()] }, null, 2) + '\n';
    try {
      await fsp.writeFile(tmp, payload, { mode: 0o600, flag: 'wx' });
      await fsp.rename(tmp, this.file);
    } finally {
      await fsp.unlink(tmp).catch(err => { if (err.code !== 'ENOENT') throw err; });
    }
    this.accounts = map;
    this.digest = crypto.createHash('sha256').update(payload, 'utf8').digest('hex');
  }

  mutate(action) {
    const run = this.queue.then(async () => {
      if (fs.existsSync(this.file)) this.loadSync();
      const copy = new Map();
      for (const [key, item] of this.accounts) {
        copy.set(key, {
          ...item,
          password: { ...item.password },
          recoveryHashes: [...item.recoveryHashes]
        });
      }
      const result = action(copy);
      await this.persist(copy);
      for (const listener of this.listeners) listener();
      return result;
    });
    this.queue = run.catch(() => {});
    return run;
  }

  createAccount({ account, password, totpSecret, recoveryHashes, role = 'user' }) {
    const id = accountName(account);
    if (role !== 'admin' && role !== 'user') throw new Error('invalid_role');
    const passwordRecord = hashPassword(password);
    base32Decode(totpSecret);
    if (!Array.isArray(recoveryHashes) || recoveryHashes.length === 0) throw new Error('invalid_recovery_codes');
    return this.mutate(map => {
      if (map.has(id)) throw new Error('account_exists');
      map.set(id, {
        account: id,
        role,
        enabled: true,
        password: passwordRecord,
        totpSecret,
        recoveryHashes: [...recoveryHashes],
        updatedAt: Math.floor(this.clock() / 1000)
      });
      return { account: id, role, enabled: true, recoveryCount: recoveryHashes.length };
    });
  }

  setRole(account, role) {
    const id = accountName(account);
    if (role !== 'admin' && role !== 'user') throw new Error('invalid_role');
    return this.mutate(map => {
      const entry = map.get(id);
      if (!entry) throw new Error('account_not_found');
      entry.role = role;
      entry.updatedAt = Math.floor(this.clock() / 1000);
      return { account: id, role: entry.role, enabled: entry.enabled };
    });
  }

  setEnabled(account, enabled) {
    const id = accountName(account);
    return this.mutate(map => {
      const entry = map.get(id);
      if (!entry) throw new Error('account_not_found');
      entry.enabled = Boolean(enabled);
      entry.updatedAt = Math.floor(this.clock() / 1000);
      return { account: id, role: entry.role, enabled: entry.enabled };
    });
  }

  resetTotp({ account, totpSecret, recoveryHashes }) {
    const id = accountName(account);
    base32Decode(totpSecret);
    if (!Array.isArray(recoveryHashes) || recoveryHashes.length === 0) throw new Error('invalid_recovery_codes');
    return this.mutate(map => {
      const entry = map.get(id);
      if (!entry) throw new Error('account_not_found');
      entry.totpSecret = totpSecret;
      entry.recoveryHashes = [...recoveryHashes];
      entry.updatedAt = Math.floor(this.clock() / 1000);
      return { account: id, role: entry.role, enabled: entry.enabled, recoveryCount: recoveryHashes.length };
    });
  }

  listSummary() {
    if (fs.existsSync(this.file)) this.loadSync();
    return [...this.accounts.values()].map(item => ({
      account: item.account,
      role: item.role,
      enabled: item.enabled,
      recoveryCodesRemaining: item.recoveryHashes.length,
      updatedAt: item.updatedAt
    }));
  }

  readInvitesSync() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.invitesFile, 'utf8'));
      if (raw?.version === 1 && Array.isArray(raw.invites)) return raw.invites;
    } catch (err) {
      if (err.code !== 'ENOENT') return [];
    }
    return [];
  }

  writeInvitesSync(next) {
    fs.mkdirSync(path.dirname(this.invitesFile), { recursive: true, mode: 0o700 });
    const tmp = `${this.invitesFile}.${crypto.randomBytes(6).toString('hex')}.tmp`;
    const body = JSON.stringify({ version: 1, invites: next }, null, 2) + '\n';
    fs.writeFileSync(tmp, body, { mode: 0o600 });
    fs.chmodSync(tmp, 0o600);
    fs.renameSync(tmp, this.invitesFile);
  }

  mutateInvites(fn) {
    const run = this.queue.then(async () => {
      const existing = this.readInvitesSync();
      const { next, result } = await fn(existing);
      this.writeInvitesSync(next);
      return result;
    });
    this.queue = run.catch(() => {});
    return run;
  }

  // 管理员签发一次性普通用户注册邀请令牌（仅存 SHA-256 摘要，用过即毁）。
  async issueRegisterInvite({ issuedBy, presetAccount = null, ttlSeconds = 600 }) {
    const issuerId = accountName(issuedBy);
    const normalizedPreset = presetAccount ? accountName(presetAccount) : null;
    if (!Number.isInteger(ttlSeconds) || ttlSeconds < 60 || ttlSeconds > 3600) {
      throw new Error('invalid_arguments');
    }
    return this.mutateInvites(invites => {
      if (fs.existsSync(this.file)) this.loadSync();
      const issuer = this.accounts.get(issuerId);
      if (!issuer || !issuer.enabled || issuer.role !== 'admin') throw new Error('forbidden');
      if (normalizedPreset && this.accounts.has(normalizedPreset)) throw new Error('account_exists');
      const nowSec = Math.floor(this.clock() / 1000);
      const active = invites.filter(item =>
        item && typeof item.inviteId === 'string' && typeof item.tokenHash === 'string' &&
        Number.isSafeInteger(item.expiresAt) && item.expiresAt > nowSec
      );
      while (active.length >= 32) active.shift();
      const inviteId = crypto.randomBytes(6).toString('hex');
      const token = crypto.randomBytes(32).toString('base64url');
      const tokenHash = crypto.createHash('sha256').update(token, 'ascii').digest('hex');
      const expiresAt = nowSec + ttlSeconds;
      active.push({
        inviteId,
        tokenHash,
        issuedBy: issuerId,
        presetAccount: normalizedPreset,
        createdAt: nowSec,
        expiresAt
      });
      return {
        next: active,
        result: { inviteId, token, issuedBy: issuerId, presetAccount: normalizedPreset, createdAt: nowSec, expiresAt }
      };
    });
  }

  listRegisterInvites() {
    const nowSec = Math.floor(this.clock() / 1000);
    return this.readInvitesSync()
      .filter(item => item && typeof item.inviteId === 'string' && Number.isSafeInteger(item.expiresAt) && item.expiresAt > nowSec)
      .map(item => ({
        inviteId: item.inviteId,
        issuedBy: item.issuedBy,
        presetAccount: item.presetAccount ?? null,
        createdAt: item.createdAt ?? 0,
        expiresAt: item.expiresAt
      }));
  }

  async revokeRegisterInvite(inviteId) {
    if (typeof inviteId !== 'string' || !/^[0-9a-f]{12}$/.test(inviteId)) {
      throw new Error('invite_not_found');
    }
    return this.mutateInvites(invites => {
      const nowSec = Math.floor(this.clock() / 1000);
      let removed = false;
      const kept = [];
      for (const item of invites) {
        if (!item || !Number.isSafeInteger(item.expiresAt) || item.expiresAt <= nowSec) continue;
        if (item.inviteId === inviteId) {
          removed = true;
          continue;
        }
        kept.push(item);
      }
      if (!removed) throw new Error('invite_not_found');
      return { next: kept, result: { inviteId, revoked: true } };
    });
  }

  // 未注册 APK 扫码消费管理员注册邀请，原子创建 role:'user' 普通账号并销毁邀请令牌。
  async registerWithInvite({ token, account, password, totpSecret, totp, clientIp = 'unknown' }) {
    const now = this.clock();
    const ipKey = `ip:${clientIp}`;
    if (this.checkLocked(this.ipFailures, ipKey, now)) throw new Error('rate_limited');
    if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{32,128}$/.test(token)) {
      this.recordFailure(this.ipFailures, ipKey, now, true);
      throw new Error('invite_invalid');
    }
    const id = accountName(account);
    validatePasswordPolicy(password);
    let secretBytes;
    try {
      secretBytes = base32Decode(totpSecret);
    } catch {
      throw new Error('invalid_totp_secret');
    }
    if (secretBytes.length < 16 || secretBytes.length > 64) {
      throw new Error('invalid_totp_secret');
    }
    const normalizedSecret = String(totpSecret).trim().toUpperCase().replace(/=+$/, '');
    if (typeof totp !== 'string' || !/^\d{6}$/.test(totp)) {
      this.recordFailure(this.ipFailures, ipKey, now, true);
      throw new Error('totp_verification_failed');
    }
    const totpMatched = [-1, 0, 1].some(offset => {
      const expected = totpCode(normalizedSecret, now, offset);
      return crypto.timingSafeEqual(Buffer.from(expected, 'ascii'), Buffer.from(totp, 'ascii'));
    });
    if (!totpMatched) {
      this.recordFailure(this.ipFailures, ipKey, now, true);
      throw new Error('totp_verification_failed');
    }
    const targetHash = Buffer.from(crypto.createHash('sha256').update(token, 'ascii').digest('hex'), 'ascii');
    // 先做快速只读邀请预检，避免未认证匿名请求用无效邀请码触发高开销 scrypt 派生（进队列后仍原子二次核验防 TOCTOU）。
    {
      if (fs.existsSync(this.file)) this.loadSync();
      const preNowSec = Math.floor(now / 1000);
      let preMatched = null;
      for (const item of this.readInvitesSync()) {
        if (!item || typeof item.tokenHash !== 'string' || !/^[0-9a-f]{64}$/.test(item.tokenHash) ||
            !Number.isSafeInteger(item.expiresAt) || item.expiresAt <= preNowSec) continue;
        const candidate = Buffer.from(item.tokenHash, 'ascii');
        if (candidate.length === targetHash.length && crypto.timingSafeEqual(candidate, targetHash)) {
          preMatched = item;
          break;
        }
      }
      const preIssuer = preMatched ? this.accounts.get(preMatched.issuedBy) : null;
      if (!preMatched || !preIssuer || !preIssuer.enabled || preIssuer.role !== 'admin') {
        this.recordFailure(this.ipFailures, ipKey, now, true);
        throw new Error('invite_invalid');
      }
      if (preMatched.presetAccount && preMatched.presetAccount !== id) throw new Error('account_mismatch');
      if (this.accounts.has(id)) throw new Error('account_exists');
    }
    const salt = crypto.randomBytes(16);
    const derived = await scryptAsync(password, salt, 64, SCRYPT_PARAMS);
    const passwordRecord = { salt: salt.toString('hex'), hash: derived.toString('hex') };
    const recovery = generateRecoveryCodes(8);

    const run = this.queue.then(async () => {
      if (fs.existsSync(this.file)) this.loadSync();
      const nowSec = Math.floor(now / 1000);
      const existingInvites = this.readInvitesSync();
      let matched = null;
      let matchedIndex = -1;
      const active = [];
      for (const item of existingInvites) {
        if (!item || typeof item.tokenHash !== 'string' || !/^[0-9a-f]{64}$/.test(item.tokenHash) ||
            !Number.isSafeInteger(item.expiresAt) || item.expiresAt <= nowSec) {
          continue;
        }
        const candidate = Buffer.from(item.tokenHash, 'ascii');
        if (!matched && candidate.length === targetHash.length && crypto.timingSafeEqual(candidate, targetHash)) {
          matched = item;
          matchedIndex = active.length;
        }
        active.push(item);
      }
      if (!matched) {
        this.recordFailure(this.ipFailures, ipKey, now, true);
        throw new Error('invite_invalid');
      }
      const issuer = this.accounts.get(matched.issuedBy);
      if (!issuer || !issuer.enabled || issuer.role !== 'admin') {
        active.splice(matchedIndex, 1);
        this.writeInvitesSync(active);
        this.recordFailure(this.ipFailures, ipKey, now, true);
        throw new Error('invite_invalid');
      }
      if (matched.presetAccount && matched.presetAccount !== id) {
        throw new Error('account_mismatch');
      }
      if (this.accounts.has(id)) {
        throw new Error('account_exists');
      }
      const copy = new Map();
      for (const [key, item] of this.accounts) {
        copy.set(key, { ...item, password: { ...item.password }, recoveryHashes: [...item.recoveryHashes] });
      }
      copy.set(id, {
        account: id,
        role: 'user',
        enabled: true,
        password: passwordRecord,
        totpSecret: normalizedSecret,
        recoveryHashes: [...recovery.hashes],
        updatedAt: nowSec
      });
      await this.persist(copy);
      active.splice(matchedIndex, 1);
      this.writeInvitesSync(active);
      for (const listener of this.listeners) listener();
      this.clearFailure(this.ipFailures, ipKey);
      return {
        account: id,
        role: 'user',
        enabled: true,
        recoveryCodes: recovery.codes,
        inviteId: matched.inviteId,
        issuedBy: matched.issuedBy
      };
    });
    this.queue = run.catch(() => {});
    return run;
  }

  // 本机 CLI 签发一次性短期扫码绑定令牌（仅存 SHA-256 摘要，绝不落盘明文令牌或账号口令）。
  async issueEnrollToken({ account, role = 'controller', ttlSeconds = 300 }) {
    const id = accountName(account);
    if (!['controller', 'host'].includes(role)) throw new Error('invalid_role');
    if (!Number.isInteger(ttlSeconds) || ttlSeconds < 60 || ttlSeconds > 900) throw new Error('invalid_arguments');
    return this.mutateTokens(tokens => {
      if (fs.existsSync(this.file)) this.loadSync();
      const record = this.accounts.get(id);
      if (!record || !record.enabled) throw new Error('account_not_found');
      const nowSec = Math.floor(this.clock() / 1000);
      const active = tokens.filter(t => t && typeof t.tokenHash === 'string' && Number.isSafeInteger(t.expiresAt) && t.expiresAt > nowSec);
      while (active.length >= 32) active.shift();
      const token = crypto.randomBytes(32).toString('base64url');
      const tokenHash = crypto.createHash('sha256').update(token, 'ascii').digest('hex');
      const expiresAt = nowSec + ttlSeconds;
      active.push({ tokenHash, account: id, role, expiresAt });
      return { next: active, result: { token, account: id, role, expiresAt } };
    });
  }

  // /enroll 一次性消费扫码绑定令牌：校验 IP 限流、哈希、有效期、角色与账号启用状态后原子删除防重放。
  async consumeEnrollToken({ token, role, clientIp = 'unknown' }) {
    const now = this.clock();
    const ipKey = `ip:${clientIp}`;
    if (this.checkLocked(this.ipFailures, ipKey, now)) throw new Error('rate_limited');
    if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{32,128}$/.test(token) || !['controller', 'host'].includes(role)) {
      this.recordFailure(this.ipFailures, ipKey, now, true);
      throw new Error('auth_failed');
    }
    const targetHash = Buffer.from(crypto.createHash('sha256').update(token, 'ascii').digest('hex'), 'ascii');
    try {
      const matched = await this.mutateTokens(tokens => {
        if (fs.existsSync(this.file)) this.loadSync();
        const nowSec = Math.floor(now / 1000);
        let found = null;
        const kept = [];
        for (const item of tokens) {
          if (!item || typeof item.tokenHash !== 'string' || !/^[0-9a-f]{64}$/.test(item.tokenHash) || !Number.isSafeInteger(item.expiresAt) || item.expiresAt <= nowSec) {
            continue;
          }
          const candidate = Buffer.from(item.tokenHash, 'ascii');
          if (!found && candidate.length === targetHash.length && crypto.timingSafeEqual(candidate, targetHash)) {
            if (item.role !== role) {
              kept.push(item);
              continue;
            }
            const accountRec = this.accounts.get(item.account);
            if (!accountRec || !accountRec.enabled) continue;
            found = { account: item.account, role: item.role, method: 'enroll_token' };
            continue; // 一次性消费：不再写回
          }
          kept.push(item);
        }
        return { next: kept, result: found };
      });
      if (!matched) {
        this.recordFailure(this.ipFailures, ipKey, now, true);
        throw new Error('auth_failed');
      }
      this.clearFailure(this.ipFailures, ipKey);
      return matched;
    } catch (error) {
      if (error.message === 'auth_failed') throw error;
      this.recordFailure(this.ipFailures, ipKey, now, true);
      throw new Error('auth_failed');
    }
  }

  mutateTokens(fn) {
    const run = this.queue.then(async () => {
      let existing = [];
      try {
        const raw = JSON.parse(fs.readFileSync(this.tokensFile, 'utf8'));
        if (raw?.version === 1 && Array.isArray(raw.tokens)) existing = raw.tokens;
      } catch (err) {
        if (err.code !== 'ENOENT') existing = [];
      }
      const { next, result } = fn(existing);
      fs.mkdirSync(path.dirname(this.tokensFile), { recursive: true, mode: 0o700 });
      const tmp = `${this.tokensFile}.${crypto.randomBytes(6).toString('hex')}.tmp`;
      const body = JSON.stringify({ version: 1, tokens: next }, null, 2) + '\n';
      fs.writeFileSync(tmp, body, { mode: 0o600 });
      fs.chmodSync(tmp, 0o600);
      fs.renameSync(tmp, this.tokensFile);
      return result;
    });
    this.queue = run.catch(() => {});
    return run;
  }

  // 仅限本机 CLI 调用：校验口令通过后返回当前 TOTP 密钥与 URI，用于换机重绑手机验证器。
  exportTotpForLocalCli(account, password, issuer = 'AASC-Relay') {
    const id = accountName(account);
    if (fs.existsSync(this.file)) this.loadSync();
    const record = this.accounts.get(id);
    if (!verifyPasswordHash(password, record?.password) || !record) {
      throw new Error('auth_failed');
    }
    return {
      account: id,
      enabled: record.enabled,
      secret: record.totpSecret,
      uri: totpUri(id, record.totpSecret, issuer)
    };
  }

  checkLocked(bucket, key, now) {
    const state = bucket.get(key);
    if (!state) return false;
    if (state.lockedUntil > now) return true;
    if (now - state.windowStart > 15 * 60 * 1000) bucket.delete(key);
    return false;
  }

  recordFailure(bucket, key, now, allowEvictOldest = false) {
    if (bucket.size >= 4096 && !bucket.has(key)) {
      for (const [k, v] of bucket) {
        if (now > v.lockedUntil && now - v.windowStart > 15 * 60 * 1000) bucket.delete(k);
      }
      // 仅对 IP 失败表按最老插入项限量淘汰，绝不全表清空，也绝不淘汰有效账号锁定记录。
      if (allowEvictOldest && bucket.size >= 4096) {
        for (const k of bucket.keys()) {
          bucket.delete(k);
          if (bucket.size < 4096) break;
        }
      }
    }
    let state = bucket.get(key);
    if (!state || now - state.windowStart > 15 * 60 * 1000) {
      state = { count: 0, windowStart: now, lockedUntil: 0 };
      bucket.set(key, state);
    }
    state.count += 1;
    if (state.count >= 5) state.lockedUntil = now + 15 * 60 * 1000;
  }

  clearFailure(bucket, key) { bucket.delete(key); }

  pruneUsedTotp(now) {
    for (const [key, expiresAt] of this.usedTotp) {
      if (expiresAt <= now) this.usedTotp.delete(key);
    }
  }

  // 双因子校验（口令 + TOTP 或一次性恢复码），按 IP 与账号双维度限流，防枚举、防爆破、防重放。
  async verify({ account, password, totp, recoveryCode, clientIp = 'unknown' }) {
    const now = this.clock();
    const ipKey = `ip:${clientIp}`;
    let normalizedAccount = null;
    try { normalizedAccount = accountName(account); } catch { /* 走统一恒定时间失败 */ }
    const acctKey = normalizedAccount ? `acct:${normalizedAccount}` : null;

    if (this.checkLocked(this.ipFailures, ipKey, now) || (acctKey && this.checkLocked(this.acctFailures, acctKey, now))) {
      throw new Error('rate_limited');
    }

    if (!this.refresh()) throw new Error('auth_unavailable');

    const record = normalizedAccount ? this.accounts.get(normalizedAccount) : null;
    const passwordOk = await verifyPasswordHashAsync(password, record?.password);
    if (!record || !record.enabled || !passwordOk) {
      this.recordFailure(this.ipFailures, ipKey, now, true);
      if (acctKey) this.recordFailure(this.acctFailures, acctKey, now, false);
      throw new Error('auth_failed');
    }

    if (recoveryCode !== undefined && recoveryCode !== null && recoveryCode !== '') {
      const normalizedRecovery = normalizeRecoveryInput(recoveryCode);
      if (!normalizedRecovery) {
        this.recordFailure(this.ipFailures, ipKey, now, true);
        this.recordFailure(this.acctFailures, acctKey, now, false);
        throw new Error('auth_failed');
      }
      const digest = hashRecoveryCode(normalizedRecovery);
      let consumed = false;
      await this.mutate(map => {
        const current = map.get(normalizedAccount);
        if (!current || !current.enabled) return;
        const index = current.recoveryHashes.findIndex(item =>
          crypto.timingSafeEqual(Buffer.from(item, 'hex'), Buffer.from(digest, 'hex')));
        if (index >= 0) {
          current.recoveryHashes.splice(index, 1);
          current.updatedAt = Math.floor(now / 1000);
          consumed = true;
        }
      });
      if (!consumed) {
        this.recordFailure(this.ipFailures, ipKey, now, true);
        this.recordFailure(this.acctFailures, acctKey, now, false);
        throw new Error('auth_failed');
      }
      this.clearFailure(this.ipFailures, ipKey);
      this.clearFailure(this.acctFailures, acctKey);
      return { account: normalizedAccount, method: 'recovery' };
    }

    if (typeof totp !== 'string' || !/^\d{6}$/.test(totp)) {
      this.recordFailure(this.ipFailures, ipKey, now, true);
      this.recordFailure(this.acctFailures, acctKey, now, false);
      throw new Error('auth_failed');
    }

    this.pruneUsedTotp(now);
    const currentStep = Math.floor(now / 1000 / 30);
    let matchedStep = null;
    for (const offset of [-1, 0, 1]) {
      const expected = totpCode(record.totpSecret, now, offset);
      if (crypto.timingSafeEqual(Buffer.from(expected, 'ascii'), Buffer.from(totp, 'ascii'))) {
        matchedStep = currentStep + offset;
        break;
      }
    }
    if (matchedStep === null) {
      this.recordFailure(this.ipFailures, ipKey, now, true);
      this.recordFailure(this.acctFailures, acctKey, now, false);
      throw new Error('auth_failed');
    }

    const replayKey = `${normalizedAccount}:${matchedStep}:${totp}`;
    if (this.usedTotp.has(replayKey)) {
      this.recordFailure(this.ipFailures, ipKey, now, true);
      this.recordFailure(this.acctFailures, acctKey, now, false);
      throw new Error('auth_failed');
    }
    this.usedTotp.set(replayKey, now + 90 * 1000);
    this.clearFailure(this.ipFailures, ipKey);
    this.clearFailure(this.acctFailures, acctKey);
    return { account: normalizedAccount, method: 'totp' };
  }
}

function promptLine(question, hidden = false) {
  return new Promise((resolve, reject) => {
    if (!hidden || !process.stdin.isTTY) {
      const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
      rl.question(question, answer => { rl.close(); resolve(answer); });
      return;
    }
    process.stdout.write(question);
    let value = '';
    const stdin = process.stdin;
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    const onData = ch => {
      if (ch === '\r' || ch === '\n') {
        stdin.setRawMode(false);
        stdin.pause();
        stdin.removeListener('data', onData);
        process.stdout.write('\n');
        resolve(value);
      } else if (ch === '\u0003') {
        stdin.setRawMode(false);
        stdin.pause();
        stdin.removeListener('data', onData);
        process.stdout.write('\n');
        reject(new Error('cancelled'));
      } else if (ch === '\u007f' || ch === '\b') {
        value = value.slice(0, -1);
      } else {
        value += ch;
      }
    };
    stdin.on('data', onData);
  });
}

function formatBindUri({ relay, pin = 'ca', stun = '', token, role = 'controller' }) {
  const params = new URLSearchParams();
  params.set('relay', relay);
  params.set('pin', pin);
  if (stun) params.set('stun', stun);
  params.set('token', token);
  if (role && role !== 'controller') params.set('role', role);
  return `aasc-bind://v1?${params.toString()}`;
}

function parseCliArgs(argv) {
  const command = argv[0];
  const values = {};
  for (let i = 1; i < argv.length; i += 2) {
    if (!['--data', '--account', '--issuer', '--relay', '--pin', '--stun', '--role', '--ttl'].includes(argv[i]) || argv[i + 1] === undefined) {
      throw new Error('invalid_arguments');
    }
    values[argv[i].slice(2)] = argv[i + 1];
  }
  if (!command || !values.data) throw new Error('invalid_arguments');
  return { command, ...values };
}

async function runCli(argv) {
  const args = parseCliArgs(argv);
  const store = new AccountStore(args.data);
  if (args.command === 'list') {
    process.stdout.write(JSON.stringify(store.listSummary(), null, 2) + '\n');
    return;
  }
  const id = accountName(args.account);
  if (args.command === 'set-admin') {
    const result = await store.setRole(id, 'admin');
    process.stdout.write(`已将账号 ${result.account} 设为管理员\n`);
    return;
  }
  if (args.command === 'unset-admin') {
    const result = await store.setRole(id, 'user');
    process.stdout.write(`已取消账号 ${result.account} 的管理员权限（恢复为普通用户）\n`);
    return;
  }
  if (args.command === 'disable') {
    const result = await store.setEnabled(id, false);
    process.stdout.write(`已停用账号 ${result.account}\n`);
    return;
  }
  if (args.command === 'enable') {
    const result = await store.setEnabled(id, true);
    process.stdout.write(`已启用账号 ${result.account}\n`);
    return;
  }
  if (args.command === 'bind-qr') {
    if (!args.relay || !/^wss:\/\/[^/\s?#]+(?:\/[a-z0-9][a-z0-9_-]{0,31})?\/devices$/i.test(args.relay)) {
      throw new Error('invalid_arguments');
    }
    const role = args.role ?? 'controller';
    const ttl = args.ttl ? Number(args.ttl) : 300;
    const pin = args.pin ?? 'ca';
    const parsedRelay = new URL(args.relay);
    const defaultStun = parsedRelay.port === '' ? `stun:${parsedRelay.hostname}:443` : '';
    const stun = args.stun !== undefined ? args.stun : defaultStun;
    const password = await promptLine(`请输入账号 ${id} 的口令以生成一次性绑定二维码：`, true);
    const info = store.exportTotpForLocalCli(id, password, args.issuer);
    if (!info.enabled) throw new Error('account_disabled');
    const issued = await store.issueEnrollToken({ account: id, role, ttlSeconds: ttl });
    const uri = formatBindUri({ relay: args.relay, pin, stun, token: issued.token, role });
    process.stdout.write(`\n已为账号 ${id} 生成一次性设备绑定二维码（角色：${role}，有效期 ${ttl} 秒，用过即毁）：\n`);
    process.stdout.write(`绑定码：${uri}\n\n`);
    process.stdout.write(renderQrTerminal(uri) + '\n\n');
    return;
  }
  if (args.command === 'show-2fa') {
    const password = await promptLine(`请输入账号 ${id} 的口令以查看两步认证二维码：`, true);
    const info = store.exportTotpForLocalCli(id, password, args.issuer);
    process.stdout.write(`\n账号：${info.account}（状态：${info.enabled ? '启用' : '已停用'}）\n`);
    process.stdout.write(`密钥（Base32）：${info.secret}\nURI：${info.uri}\n\n`);
    process.stdout.write(renderQrTerminal(info.uri) + '\n\n');
    return;
  }
  if (args.command === 'init' || args.command === 'reset-2fa') {
    let password = '';
    if (args.command === 'init') {
      password = await promptLine(`请为账号 ${id} 设置口令（至少 10 位）：`, true);
      validatePasswordPolicy(password);
      const confirm = await promptLine('请再次输入口令确认：', true);
      if (password !== confirm) throw new Error('password_mismatch');
    }
    const secret = generateTotpSecret();
    const uri = totpUri(id, secret, args.issuer);
    process.stdout.write(`\n请使用手机验证器 App（Google / 微软 Authenticator / Bitwarden）扫码或手动绑定以下 TOTP：\n`);
    process.stdout.write(`账号：${id}\n密钥（Base32）：${secret}\nURI：${uri}\n\n`);
    process.stdout.write(renderQrTerminal(uri) + '\n\n');
    const code = (await promptLine('请输入验证器当前显示的 6 位动态码以完成绑定：', false)).trim();
    const now = Date.now();
    const matched = [-1, 0, 1].some(offset => totpCode(secret, now, offset) === code);
    if (!matched) throw new Error('totp_verification_failed');
    const recovery = generateRecoveryCodes(8);
    if (args.command === 'init') {
      await store.createAccount({ account: id, password, totpSecret: secret, recoveryHashes: recovery.hashes });
    } else {
      await store.resetTotp({ account: id, totpSecret: secret, recoveryHashes: recovery.hashes });
    }
    process.stdout.write(`\n账号 ${id} 两步认证绑定成功！以下一次性恢复码仅显示一次，请离线保存：\n`);
    for (const item of recovery.codes) process.stdout.write(`  ${item}\n`);
    return;
  }
  throw new Error('invalid_arguments');
}

if (require.main === module) {
  runCli(process.argv.slice(2)).catch(err => {
    process.stderr.write(`执行失败：${err.message}\n`);
    process.exitCode = 1;
  });
}

module.exports = {
  AccountStore,
  accountName,
  base32Encode,
  base32Decode,
  generateTotpSecret,
  totpCode,
  totpUri,
  hashPassword,
  verifyPasswordHash,
  generateRecoveryCodes,
  formatBindUri
};
