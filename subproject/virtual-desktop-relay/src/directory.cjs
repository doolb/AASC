'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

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

class Directory {
  constructor(file, admin) {
    this.file = path.resolve(file);
    this.admin = fingerprint(admin);
    this.devices = new Map();
    this.grants = new Map();
    this.queue = Promise.resolve();
  }

  async load() {
    let state;
    try { state = JSON.parse(await fs.readFile(this.file, 'utf8')); }
    catch (error) { if (error.code === 'ENOENT') return; throw error; }
    if (state.version !== 1 || !Array.isArray(state.devices) || !Array.isArray(state.grants)) throw new Error('invalid_directory');
    for (const item of state.devices) {
      const id = fingerprint(item.id);
      if (!['host', 'controller'].includes(item.role) || this.devices.has(id) || id === this.admin) throw new Error('invalid_directory');
      const lastSeen = item.lastSeen ?? null;
      if (lastSeen !== null && (!Number.isSafeInteger(lastSeen) || lastSeen < 0)) throw new Error('invalid_directory');
      this.devices.set(id, { id, name: deviceName(item.name), role: item.role, lastSeen });
    }
    for (const item of state.grants) {
      const controller = fingerprint(item.controller);
      const host = fingerprint(item.host);
      if (this.devices.get(controller)?.role !== 'controller' || this.devices.get(host)?.role !== 'host') throw new Error('invalid_directory');
      this.grants.set(`${controller}:${host}`, { controller, host });
    }
  }

  // 写临时文件再原子替换，失败时不改变内存中的权威目录。
  async persist(devices, grants) {
    await fs.mkdir(path.dirname(this.file), { recursive: true, mode: 0o700 });
    const tmp = `${this.file}.${crypto.randomBytes(8).toString('hex')}.tmp`;
    const data = JSON.stringify({ version: 1, devices: [...devices.values()], grants: [...grants.values()] });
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
      const result = action(devices, grants);
      await this.persist(devices, grants);
      this.devices = devices;
      this.grants = grants;
      return result;
    });
    this.queue = run.catch(() => {});
    return run;
  }

  register(message) {
    const id = fingerprint(message.deviceId);
    const name = deviceName(message.name);
    if (id === this.admin || !['host', 'controller'].includes(message.role)) throw new Error('invalid_role');
    return this.mutate((devices, grants) => {
      const previous = devices.get(id);
      if (previous && previous.role !== message.role) throw new Error('role_change_requires_removal');
      const device={ id, name, role: message.role, lastSeen: previous?.lastSeen ?? null };
      devices.set(id, device);
      return device;
    });
  }

  rename(id, name) {
    id = fingerprint(id); name = deviceName(name);
    return this.mutate((devices) => {
      const device = devices.get(id);
      if (!device) throw new Error('device_not_found');
      const changed = { ...device, name };
      devices.set(id, changed);
      return changed;
    });
  }

  lastSeen(id) {
    return this.mutate((devices) => {
      const device = devices.get(id);
      if (device) devices.set(id, { ...device, lastSeen: Date.now() });
    });
  }

  remove(id) {
    id = fingerprint(id);
    return this.mutate((devices, grants) => {
      if (!devices.delete(id)) throw new Error('device_not_found');
      for (const [key, grant] of grants) if (grant.host === id || grant.controller === id) grants.delete(key);
      return { id };
    });
  }

  permission(message) {
    const controller = fingerprint(message.controller);
    const host = fingerprint(message.host);
    if (typeof message.allowed !== 'boolean') throw new Error('invalid_permission');
    return this.mutate((devices, grants) => {
      if (devices.get(controller)?.role !== 'controller' || devices.get(host)?.role !== 'host') throw new Error('device_not_found');
      const key = `${controller}:${host}`;
      if (message.allowed) grants.set(key, { controller, host });
      else grants.delete(key);
      return { controller, host, allowed: message.allowed };
    });
  }

  permissions() { return [...this.grants.values()]; }

  visible(id, online, endpoints) {
    const requester = this.devices.get(id);
    const devices = [...this.devices.values()].filter((device) => {
      if (id === this.admin || device.id === id) return true;
      return requester?.role === 'controller' && device.role === 'host' && this.grants.has(`${id}:${device.id}`);
    });
    return devices.map((device) => ({ ...device, online: online.has(device.id), ...(endpoints.has(device.id) ? { endpoint: endpoints.get(device.id) } : {}) }));
  }
}

module.exports = { Directory, fingerprint };
