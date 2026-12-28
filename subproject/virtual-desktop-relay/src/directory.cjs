'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { adaptersOf } = require('./wake.cjs');
const crypto = require('node:crypto');
const { accountName } = require('./auth-accounts.cjs');

// 证书指纹作为设备身份；不接受可变名称或地址冒充设备。
function fingerprint(value) {
  if (typeof value !== 'string') throw new Error('invalid_fingerprint');
  const normalized = value.replace(/:/g, '').toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(normalized)) throw new Error('invalid_fingerprint');
  return normalized;
}

function deviceName(value) {
  if (typeof value !== 'string') throw new Error('invalid_name');
  const name = value.trim();
  if (!name || name.length > 80 || /[\x00-\x1f\x7f]/.test(name)) throw new Error('invalid_name');
  return name;
}

// 校验宿主上报的只读网关元数据（不含私钥与密码，仅下发给同账号已授权控制端用于一键连接）。
function validateGatewayMeta(gateway) {
  if (!gateway || typeof gateway !== 'object' || Array.isArray(gateway)) throw new Error('invalid_endpoint');
  const name = typeof gateway.name === 'string' ? gateway.name.trim() : '';
  const port = gateway.port;
  if (!name || name.length > 128 || !/^[A-Za-z0-9._:-]+$/.test(name) || !Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new Error('invalid_endpoint');
  }
  return { name, port, fingerprint: fingerprint(gateway.fingerprint) };
}

// 授权有效期统一使用 UTC Unix 秒，拒绝 0、字符串和超出原生端可表示范围的时刻。
function validDeadline(value) {
  return Number.isSafeInteger(value) && value > 0 && value <= 253402300799;
}

// 业务操作细粒度范围白名单，与宿主 RemoteAccessPolicy.Scopes 保持一致。
const PLUGIN_SCOPES = new Set([
  'media', 'input', 'input.touch', 'clipboard', 'telemetry', 'display',
  'settings', 'power', 'files.read', 'files.write', 'port.forward', 'apps', 'wake',
  'media.turn', 'annotate', 'workstation.lock', 'audio.mute'
]);
const DEFAULT_ENROLL_SCOPES = ['media', 'input', 'clipboard', 'telemetry', 'files.read', 'files.write', 'port.forward'];

function normalizeScopes(value, errorCode = 'invalid_permission') {
  if (!Array.isArray(value) || value.length === 0 || value.length > 32) throw new Error(errorCode);
  const seen = new Set();
  const normalized = [];
  for (const item of value) {
    if (typeof item !== 'string' || !PLUGIN_SCOPES.has(item) || seen.has(item)) throw new Error(errorCode);
    seen.add(item);
    normalized.push(item);
  }
  return normalized;
}

const skipWrite = Symbol('skipWrite');
class Directory {
  constructor(file, admin, accountChecker = null) {
    this.file = path.resolve(file);
    this.admin = fingerprint(admin);
    this.accountChecker = accountChecker;
    this.devices = new Map();
    this.wake = new Map();
    this.revoked = new Set();
    this.grants = new Map();
    this.queue = Promise.resolve();
    // 只有已认证的活动路由和宿主监听会登记，数量受各自连接上限约束。
    this.observers = new Set();
  }

  setAccountChecker(checker) {
    this.accountChecker = checker;
  }

  notifyObservers() {
    for (const refresh of [...this.observers]) refresh();
  }

  ownerOf(id) {
    return this.devices.get(id)?.owner;
  }

  isDeviceAccountActive(id) {
    const device = this.devices.get(id);
    if (!device) return false;
    if (device.owner === undefined) return true;
    return this.accountChecker ? this.accountChecker(device.owner) === true : true;
  }

  async load() {
    let state;
    try { state = JSON.parse(await fs.readFile(this.file, 'utf8')); }
    catch (error) { if (error.code === 'ENOENT') return; throw error; }
    if (![1, 2, 3, 4, 5, 6].includes(state.version) || !Array.isArray(state.devices) || !Array.isArray(state.grants)) throw new Error('invalid_directory');
    // 有吊销记录的目录使用 v6，旧程序应拒绝加载，避免误丢拒绝名单。
    if (state.version === 6) {
      if (!Array.isArray(state.revoked)) throw new Error('invalid_directory');
      this.revoked = new Set(state.revoked.map(id => fingerprint(id)));
    } else if (state.revoked !== undefined) throw new Error('invalid_directory');
    for (const item of state.devices) {
      const id = fingerprint(item.id);
      if (!['host', 'controller'].includes(item.role) || this.devices.has(id) || this.revoked.has(id) || id === this.admin) throw new Error('invalid_directory');
      const lastSeen = item.lastSeen ?? null;
      if (lastSeen !== null && (!Number.isSafeInteger(lastSeen) || lastSeen < 0)) throw new Error('invalid_directory');
      let owner;
      if (item.owner !== undefined) {
        if (state.version < 5) throw new Error('invalid_directory');
        try { owner = accountName(item.owner); } catch { throw new Error('invalid_directory'); }
      }
      this.devices.set(id, { id, name: deviceName(item.name), role: item.role, lastSeen, ...(owner === undefined ? {} : { owner }) });
    }
    // 唤醒资料不放进会被列表、管理和换证接口展开的设备对象。
    for (const item of state.wake ?? []) {
      const device = this.devices.get(item.id);
      if (!device?.owner || device.role !== 'host' || !/^[a-f0-9]{64}$/.test(item.network)) throw new Error('invalid_directory');
      this.wake.set(item.id, { network: item.network, adapters: adaptersOf(item.adapters) });
    }
    for (const item of state.grants) {
      const controller = fingerprint(item.controller);
      const host = fingerprint(item.host);
      const ctrlDevice = this.devices.get(controller);
      const hostDevice = this.devices.get(host);
      if (ctrlDevice?.role !== 'controller' || hostDevice?.role !== 'host') throw new Error('invalid_directory');
      // 严禁跨账号归属的授权条目被载入。
      if (ctrlDevice.owner !== hostDevice.owner) throw new Error('invalid_directory');
      const key = `${controller}:${host}`;
      const access = state.version === 1 && item.access === undefined ? 'original.control' : item.access;
      if (!['directory', 'original.control'].includes(access) || this.grants.has(key)) throw new Error('invalid_directory');
      const { expiresAt } = item;
      if (expiresAt !== undefined && (state.version < 3 || !validDeadline(expiresAt))) throw new Error('invalid_directory');
      let scopes;
      if (item.scopes !== undefined) {
        if (state.version < 4) throw new Error('invalid_directory');
        scopes = normalizeScopes(item.scopes, 'invalid_directory');
      }
      this.grants.set(key, {
        controller, host, access,
        ...(expiresAt === undefined ? {} : { expiresAt }),
        ...(scopes === undefined ? {} : { scopes })
      });
    }
  }

  // 写临时文件再原子替换，失败时不改变内存中的权威目录。
  async persist(devices, grants, revoked = this.revoked, wake = this.wake) {
    await fs.mkdir(path.dirname(this.file), { recursive: true, mode: 0o700 });
    const tmp = `${this.file}.${crypto.randomBytes(8).toString('hex')}.tmp`;
    // 含账号归属 owner 时升级至 v5，旧版 v1–v4 服务拒绝加载以防忽略租户隔离。
    const items = [...grants.values()];
    const hasOwner = [...devices.values()].some(d => d.owner !== undefined);
    const version = revoked.size ? 6 : hasOwner ? 5 : items.some(g => g.scopes !== undefined) ? 4 : items.some(g => g.expiresAt !== undefined) ? 3 : items.some(g => g.access === 'directory') ? 2 : 1;
    const records = Array.from(wake, ([id, info]) => ({ id, ...info }));
    const data = JSON.stringify({ version, ...(records.length ? { wake: records } : {}), ...(revoked.size ? { revoked: [...revoked] } : {}), devices: [...devices.values()], grants: items });
    try {
      await fs.writeFile(tmp, data, { mode: 0o600, flag: 'wx' });
      await fs.rename(tmp, this.file);
    } finally {
      await fs.unlink(tmp).catch((error) => { if (error.code !== 'ENOENT') throw error; });
    }
  }

  mutate(action) {
    const run = this.queue.then(async () => {
      const devices = new Map(this.devices);
      const grants = new Map(this.grants);
      const revoked = new Set(this.revoked);
      const wake = new Map(this.wake);
      const result = action(devices, grants, revoked, wake);
      if (result === skipWrite) return;
      for (const id of wake.keys()) if (!devices.has(id)) wake.delete(id);
      await this.persist(devices, grants, revoked, wake);
      this.wake = wake;
      this.revoked = revoked;
      this.devices = devices;
      this.grants = grants;
      this.notifyObservers();
      return result;
    });
    this.queue = run.catch(() => {});
    return run;
  }

  register(message, { owner, autoGrantSameOwner = false } = {}) {
    const id = fingerprint(message.deviceId);
    const name = deviceName(message.name);
    if (id === this.admin || !['host', 'controller'].includes(message.role)) throw new Error('invalid_role');
    const normalizedOwner = owner !== undefined ? accountName(owner) : (message.owner !== undefined ? accountName(message.owner) : undefined);
    return this.mutate((devices, grants) => {
      if (this.revoked.has(id)) throw new Error('forbidden');
      const previous = devices.get(id);
      if (previous && previous.owner !== normalizedOwner) throw new Error('identity_in_use');
      if (previous && previous.role !== message.role) throw new Error('role_change_requires_removal');
      const device = {
        id, name, role: message.role, lastSeen: previous?.lastSeen ?? null,
        ...(normalizedOwner === undefined ? {} : { owner: normalizedOwner })
      };
      devices.set(id, device);
      // 决策 1B：同账号新入网设备自动与本账号已有对端建立默认授权，绝不跨账号且不覆写已有显式授权。
      if (autoGrantSameOwner && normalizedOwner !== undefined) {
        for (const peer of devices.values()) {
          if (peer.id === id || peer.owner !== normalizedOwner) continue;
          if (device.role === 'controller' && peer.role === 'host') {
            const key = `${id}:${peer.id}`;
            if (!grants.has(key)) grants.set(key, { controller: id, host: peer.id, access: 'original.control', scopes: [...DEFAULT_ENROLL_SCOPES] });
          } else if (device.role === 'host' && peer.role === 'controller') {
            const key = `${peer.id}:${id}`;
            if (!grants.has(key)) grants.set(key, { controller: peer.id, host: id, access: 'original.control', scopes: [...DEFAULT_ENROLL_SCOPES] });
          }
        }
      }
      return device;
    });
  }

  rename(id, name, { actorOwner } = {}) {
    id = fingerprint(id); name = deviceName(name);
    return this.mutate((devices) => {
      const device = devices.get(id);
      if (!device) throw new Error('device_not_found');
      if (actorOwner !== undefined && device.owner !== actorOwner) throw new Error('forbidden');
      const changed = { ...device, name };
      devices.set(id, changed);
      return changed;
    });
  }

  setWake(id, info, current) {
    return this.mutate((devices, grants, revoked, wake) => {
      if (!current() || !devices.get(id)?.owner || devices.get(id).role !== 'host') return skipWrite;
      const old = wake.get(id);
      if (!info.adapters.length && !old) return skipWrite;
      if (JSON.stringify(old) === JSON.stringify(info)) return skipWrite;
      if (info.adapters.length) wake.set(id, info);
      else wake.delete(id);
    });
  }

  lastSeen(id) {
    return this.mutate((devices) => {
      const device = devices.get(id);
      if (device) devices.set(id, { ...device, lastSeen: Date.now() });
    });
  }

  remove(id, { actorOwner, revoke = false } = {}) {
    id = fingerprint(id);
    return this.mutate((devices, grants, revoked) => {
      if (revoke) revoked.add(id);
      const device = devices.get(id);
      if (!device) throw new Error('device_not_found');
      if (actorOwner !== undefined && device.owner !== actorOwner) throw new Error('forbidden');
      devices.delete(id);
      for (const [key, grant] of grants) if (grant.host === id || grant.controller === id) grants.delete(key);
      return { id };
    });
  }

  rotate(id, replacement, { actorOwner } = {}) {
    id = fingerprint(id);
    replacement = fingerprint(replacement);
    return this.mutate((devices, grants) => {
      const device = devices.get(id);
      if (!device) throw new Error('device_not_found');
      if (actorOwner !== undefined && device.owner !== actorOwner) throw new Error('forbidden');
      if (replacement === this.admin || this.revoked.has(replacement) || devices.has(replacement)) throw new Error('identity_in_use');
      const updated = { ...device, id: replacement, lastSeen: null };
      devices.delete(id);
      devices.set(replacement, updated);
      // 只替换同一设备的证书身份，保留 owner 与授权，不复用旧在线地址。
      for (const [key, grant] of [...grants]) {
        if (grant.controller !== id && grant.host !== id) continue;
        grants.delete(key);
        const controller = grant.controller === id ? replacement : grant.controller;
        const host = grant.host === id ? replacement : grant.host;
        grants.set(`${controller}:${host}`, { ...grant, controller, host });
      }
      return { previous: id, device: updated };
    });
  }

  activeGrant(controller, host) {
    const ctrl = this.devices.get(controller);
    const target = this.devices.get(host);
    if (ctrl?.role !== 'controller' || target?.role !== 'host') return;
    // 强制双端同账号归属且所属账号处于启用状态，阻断任何跨账号或已停用账号访问。
    if (ctrl.owner !== target.owner) return;
    if (!this.isDeviceAccountActive(controller) || !this.isDeviceAccountActive(host)) return;
    const grant = this.grants.get(`${controller}:${host}`);
    if (grant && (grant.expiresAt === undefined || Date.now() < grant.expiresAt * 1000)) return grant;
  }

  canControl(controller, host) {
    return this.activeGrant(controller, host)?.access === 'original.control';
  }

  // 有活动连接才排队计时。无流量也能主动回收，修改授权时按新截止重排，销毁连接时立即退订。
  watchControl(controller, host, end) {
    let timer, previous, previousScopes;
    const dispose = () => {
      clearTimeout(timer);
      this.observers.delete(refresh);
    };
    const refresh = () => {
      const grant = this.activeGrant(controller, host);
      const now = Date.now();
      const scopeSnapshot = grant?.scopes ? [...grant.scopes].sort().join(',') : '';
      // 发生过授权空档或细粒度范围变更时，不能把旧会话自动延续到新授权。
      if (grant?.access !== 'original.control' ||
          (previous !== undefined && now >= previous * 1000) ||
          (previousScopes !== undefined && scopeSnapshot !== previousScopes)) {
        dispose();
        end();
        return;
      }
      previousScopes = scopeSnapshot;
      if (previous === grant.expiresAt && timer) return;
      previous = grant.expiresAt;
      clearTimeout(timer);
      if (previous === undefined) return;
      // 超出 Node.js 单次定时上限时分段复核，不让超长授权触发毫秒级空转。
      timer = setTimeout(() => { timer = undefined; refresh(); }, Math.min(2147483647, Math.max(1, previous * 1000 - now)));
      timer.unref();
    };
    this.observers.add(refresh);
    refresh();
    return dispose;
  }

  permission(message, { actorOwner } = {}) {
    const controller = fingerprint(message.controller);
    const host = fingerprint(message.host);
    if (message.access !== undefined && !['directory', 'original.control'].includes(message.access)) throw new Error('invalid_permission');
    if (typeof message.allowed !== 'boolean') throw new Error('invalid_permission');
    if (message.expiresAt !== undefined && !validDeadline(message.expiresAt)) throw new Error('invalid_permission');
    const parsedScopes = message.scopes === undefined || message.scopes === null ? message.scopes : normalizeScopes(message.scopes);
    return this.mutate((devices, grants) => {
      const ctrl = devices.get(controller);
      const target = devices.get(host);
      if (ctrl?.role !== 'controller' || target?.role !== 'host') throw new Error('device_not_found');
      // 严禁跨账号授予或修改权限；普通账号提权后也只能操作自己名下设备。
      if (ctrl.owner !== target.owner) throw new Error('forbidden');
      if (actorOwner !== undefined && ctrl.owner !== actorOwner) throw new Error('forbidden');
      const key = `${controller}:${host}`;
      const existing = grants.get(key);
      if (!message.allowed) {
        grants.delete(key);
        return { controller, host, allowed: false, access: null };
      }
      const access = message.access ?? existing?.access ?? 'original.control';
      const expiresAt = message.expiresAt ?? existing?.expiresAt;
      if (expiresAt !== undefined && expiresAt * 1000 <= Date.now()) throw new Error('invalid_permission');
      const scopes = parsedScopes === null ? undefined : (parsedScopes ?? existing?.scopes);
      const permission = {
        controller, host, access,
        ...(expiresAt === undefined ? {} : { expiresAt }),
        ...(scopes === undefined ? {} : { scopes })
      };
      grants.set(key, permission);
      return { ...permission, allowed: true };
    });
  }

  permissions({ actorOwner } = {}) {
    if (actorOwner === undefined) return [...this.grants.values()];
    return [...this.grants.values()].filter(g =>
      this.devices.get(g.controller)?.owner === actorOwner && this.devices.get(g.host)?.owner === actorOwner);
  }

  visible(id, online, endpoints, { includeOwned = false, reverseHosts = null, gateways = null } = {}) {
    const result = [];
    const self = this.devices.get(id);
    if (id !== this.admin && !this.isDeviceAccountActive(id)) return result;
    for (const device of this.devices.values()) {
      const grant = this.activeGrant(id, device.id);
      const sameOwner = includeOwned && self?.owner !== undefined && device.owner === self.owner;
      if (id !== this.admin && device.id !== id && !grant && !sameOwner) continue;
      const reverseOnline = Boolean(reverseHosts && reverseHosts.has(device.id));
      const canSeeGateway = (grant?.access === 'original.control' || id === this.admin || device.id === id) && gateways?.has(device.id);
      result.push({
        ...device,
        online: online.has(device.id) || reverseOnline,
        ...(device.role === 'host' ? { reverseOnline } : {}),
        ...(grant ? { access: grant.access } : {}),
        ...(grant?.expiresAt !== undefined ? { expiresAt: grant.expiresAt } : {}),
        ...(grant?.scopes !== undefined ? { scopes: grant.scopes } : {}),
        ...(endpoints.has(device.id) ? { endpoint: endpoints.get(device.id) } : {}),
        ...(canSeeGateway ? { gateway: gateways.get(device.id) } : {})
      });
    }
    return result;
  }
}

module.exports = { Directory, fingerprint, validateGatewayMeta, PLUGIN_SCOPES, DEFAULT_ENROLL_SCOPES, normalizeScopes };
