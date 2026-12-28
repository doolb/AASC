'use strict';

const crypto = require('node:crypto');
const { WebSocket } = require('ws');
const { requestBudget } = require('./request-limits.cjs');

// 独立校验后只保存所需字段，禁止把主机随附的任意地址、端口或载荷转给另一台机器。
function adaptersOf(items) {
  if (!Array.isArray(items) || items.length > 8) throw new Error('invalid_message');
  return items.map(({ lan, mac }) => {
    if (typeof lan !== 'string' || !/^[0-9a-f]{64}$/.test(lan) ||
        typeof mac !== 'string' || !/^[0-9A-F][02468ACE](:[0-9A-F]{2}){5}$/.test(mac) ||
        mac === '00:00:00:00:00:00') throw new Error('invalid_message');
    return { lan, mac };
  });
}

function createWake(directory, hosts, isOnline) {
  const pending = new Map();
  const cooldown = new Set();
  const permit = requestBudget(2, 16);

  function register(id, socket, msg) {
    if (socket.wake || !directory.ownerOf(id)) return;
    const adapters = adaptersOf(msg.adapters);
    const info = { network: socket.wakeNetwork, adapters };
    socket.wake = info;
    // 一条已认证的反向控制连接只接受一次登记。旧连接迟到的登记不能覆盖新连接。
    directory.setWake(id, info, () => hosts.get(id) === socket).catch(() => {
      socket.wake = null;
    });
  }

  function candidates(controller, target) {
    if (!directory.ownerOf(controller) || !directory.canControl(controller, target)) throw new Error('forbidden');
    if (isOnline(target)) return [];
    const info = directory.wake.get(target);
    if (!info) return [];
    const result = [];
    for (const [id, socket] of hosts) {
      if (!socket.wake || socket.readyState !== WebSocket.OPEN || Date.now() >= socket.certificateExpiresAt ||
          !directory.canControl(controller, id)) continue;
      const adapter = info.adapters.find(a => socket.wake.adapters.some(b => a.lan === b.lan));
      if (!adapter) continue;
      const automatic = Boolean(info.network && info.network === socket.wake.network);
      result.push({ id, name: directory.devices.get(id).name, automatic, socket, adapter });
    }
    return result;
  }

  function options(controller, target) {
    return candidates(controller, target).map(({ id, name, automatic }) => ({ id, name, automatic }));
  }

  function send(controller, target, helper) {
    const list = candidates(controller, target);
    const selected = helper == null ? list.find(item => item.automatic) : list.find(item => item.id === helper);
    if (!selected) return { status: 'unavailable' };
    if (cooldown.has(target) || pending.has(selected.socket) || !permit(controller)) return { status: 'busy' };
    const { socket, adapter } = selected;
    const id = crypto.randomUUID();
    cooldown.add(target);
    setTimeout(() => cooldown.delete(target), 15000).unref();
    return new Promise(resolve => {
      function finish(status) {
        if (pending.get(socket)?.id !== id) return;
        pending.delete(socket);
        clearTimeout(timer);
        socket.off('close', offline);
        resolve({ status, helper: selected.id });
      }
      const offline = () => finish('unavailable');
      const timer = setTimeout(() => finish('timeout'), 5000);
      pending.set(socket, { id, finish });
      socket.once('close', offline);
      try {
        socket.send(JSON.stringify({ type: 'wake.send', id, ...adapter }), error => { if (error) offline(); });
      } catch { offline(); }
    });
  }

  function result(socket, msg) {
    const job = pending.get(socket);
    if (job && job.id === msg.id) job.finish(msg.sent === true ? 'sent' : 'failed');
  }

  return { register, options, send, result };
}

module.exports = { adaptersOf, createWake };
