'use strict';

const { requestBudget, connectionBudget } = require('./request-limits.cjs');

const { createWake } = require('./wake.cjs');
const crypto = require('node:crypto');
const { WebSocketServer, WebSocket, createWebSocketStream } = require('ws');
const { fingerprint, validateGatewayMeta } = require('./directory.cjs');

// Relay 只配对已授权的设备并转发内层 TLS 字节，不解析信令或接收目标地址。
function createRendezvous(server, directory, peerInfo, issueTurn, basePath = '', gateways = null, activity = () => {}, clientIp = req => req.socket.remoteAddress, isOnline = () => false) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 65536, perMessageDeflate: false });
  const hosts = new Map();
  const wake = createWake(directory, hosts, isOnline);
  const permit = requestBudget(12, 128);
  const permitTurn = requestBudget(4, 64);
  const admit = connectionBudget(12, 24, 192);
  const byteLimit = requestBudget(524288, 8388608);
  const messageLimit = requestBudget(256, 4096);
  const routes = new Map();
  const busy = new Map();
  let closed = false;

  function endRoute(route) {
    if (route.ended) return;
    route.ended = true;
    clearTimeout(route.timer);
    route.unwatch?.();
    routes.delete(route.id);
    if (busy.get(route.host) === route) busy.delete(route.host);
    route.left?.destroy(); route.right?.destroy();
    route.controllerSocket.terminate(); route.hostSocket?.terminate();
  }

  function revoke(controller, host) {
    for (const route of routes.values()) {
      if ((!controller || route.controller === controller || route.host === controller) && (!host || route.host === host)) endRoute(route);
    }
    if (controller && !host) hosts.get(controller)?.terminate();
  }

  function validIdentity(id, role) { return directory.devices.get(id)?.role === role && directory.isDeviceAccountActive(id); }
  function deny(ws) { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'route.error', error: 'unavailable' }), () => ws.close(1008)); }
  function parse(buffer, binary, expected) {
    if (binary || buffer.length > 2048) throw new Error('invalid_message');
    const message = JSON.parse(buffer.toString('utf8'));
    if (!message || Array.isArray(message) || typeof message !== 'object' || (Array.isArray(expected) ? !expected.includes(message.type) : message.type !== expected)) throw new Error('invalid_message');
    return message;
  }

  function hostConnected(ws, id) {
    const previous = hosts.get(id);
    if (previous && previous !== ws) { const route = busy.get(id); if (route) endRoute(route); previous.terminate(); }
    hosts.set(id, ws);
    ws.send(JSON.stringify({ type: 'route.host.ready', wakeVersion: 1 }));
    ws.on('message', (buffer, binary) => {
      // 仅当前有效宿主可以上报网关、网卡和自己的发送回执。
      try {
        if (hosts.get(id) !== ws || Date.now() >= ws.certificateExpiresAt || !permit(id) || !validIdentity(id, 'host')) throw new Error('unauthorized');
        const msg = parse(buffer, binary, ['route.host.meta', 'wake.register', 'wake.result']);
        if (msg.type === 'wake.register') return wake.register(id, ws, msg);
        if (msg.type === 'wake.result') return wake.result(ws, msg);
        if (gateways) gateways.set(id, validateGatewayMeta(msg.gateway));
      } catch {
        ws.close(1008, 'invalid_message');
      }
    });
    ws.on('close', () => {
      if (hosts.get(id) !== ws) return;
      hosts.delete(id);
      gateways?.delete(id);
      const route = busy.get(id); if (route) endRoute(route);
    });
  }

  function controllerConnected(ws, id) {
    const deadline = setTimeout(() => ws.terminate(), 10000);
    const first = (buffer, binary) => {
      clearTimeout(deadline); ws.removeListener('message', first);
      try {
        const request = parse(buffer, binary, 'route.open');
        const host = fingerprint(request.host);
        const hostControl = hosts.get(host);
        if (!permit(id) || !directory.canControl(id, host) || !hostControl || hostControl.readyState !== WebSocket.OPEN || busy.has(host) || routes.size >= 64) { deny(ws); return; }
        const route = { id: crypto.randomBytes(32).toString('hex'), host, controller: id, controllerSocket: ws, hostControl, ended: false };
        route.timer = setTimeout(() => endRoute(route), 10000);
        routes.set(route.id, route); busy.set(host, route);
        route.unwatch = directory.watchControl(id, host, () => endRoute(route));
        if (route.ended) return;
        ws.on('message', () => endRoute(route));
        ws.on('close', () => endRoute(route));
        hostControl.send(JSON.stringify({ type: 'route.offer', route: route.id }), (error) => { if (error) endRoute(route); });
      } catch { deny(ws); }
    };
    ws.on('message', first); ws.on('close', () => clearTimeout(deadline));
  }

  function dataConnected(ws, host) {
    const deadline = setTimeout(() => ws.terminate(), 10000);
    const first = (buffer, binary) => {
      clearTimeout(deadline); ws.removeListener('message', first);
      try {
        const request = parse(buffer, binary, 'route.attach');
        if (typeof request.route !== 'string' || !/^[0-9a-f]{64}$/.test(request.route)) { deny(ws); return; }
        const route = routes.get(request.route);
        if (!route || route.host !== host || route.hostSocket || route.ended || hosts.get(host) !== route.hostControl || !directory.canControl(route.controller, host)) { deny(ws); return; }
        route.hostSocket = ws; clearTimeout(route.timer);
        route.controllerSocket.removeAllListeners('message');
        route.controllerSocket.send(JSON.stringify({ type: 'route.ready' }));
        ws.send(JSON.stringify({ type: 'route.ready' }));
        const left = route.left = createWebSocketStream(route.controllerSocket, { readableHighWaterMark: 65536, writableHighWaterMark: 65536 });
        const right = route.right = createWebSocketStream(ws, { readableHighWaterMark: 65536, writableHighWaterMark: 65536 });
        // 信令仅有 TLS、协商和续验。先检查二进制、限额和授权时效，再交给带背压的双向管道。
        const check = (data, binaryFrame) => {
          if (!binaryFrame || !data.length || !directory.canControl(route.controller, host) || !messageLimit(route.controller) || !byteLimit(route.controller, data.length) ||
              Date.now() >= Math.min(ws.certificateExpiresAt, route.controllerSocket.certificateExpiresAt, route.hostControl.certificateExpiresAt)) {
            endRoute(route);
          }
        };
        route.controllerSocket.prependListener('message', check); ws.prependListener('message', check);
        left.on('error', () => endRoute(route)); right.on('error', () => endRoute(route));
        left.on('close', () => endRoute(route)); right.on('close', () => endRoute(route));
        ws.on('close', () => endRoute(route));
        left.pipe(right); right.pipe(left);
      } catch { deny(ws); }
    };
    ws.on('message', first); ws.on('close', () => clearTimeout(deadline));
  }

  // 独立短连接不会替换目录在线状态。必须是当前活跃路由的同一对证书，且两端各限一次。
  function turnConnected(ws, id) {
    const deadline = setTimeout(() => ws.terminate(), 8000);
    ws.once('close', () => clearTimeout(deadline));
    ws.once('message', (buffer, binary) => {
      try {
        const message = parse(buffer, binary, 'turn.request');
        const peer = fingerprint(message.peer);
        const isHost = validIdentity(id, 'host');
        const host = isHost ? id : peer;
        const controller = isHost ? peer : id;
        const route = busy.get(host);
        if (!issueTurn || !permitTurn(id) || !route || route.ended || route.controller !== controller ||
            route.controllerSocket.readyState !== WebSocket.OPEN || route.hostSocket?.readyState !== WebSocket.OPEN ||
            route.hostControl.readyState !== WebSocket.OPEN || !directory.canControl(controller, host) ||
            Date.now() >= Math.min(ws.certificateExpiresAt, route.controllerSocket.certificateExpiresAt,
              route.hostSocket.certificateExpiresAt, route.hostControl.certificateExpiresAt)) return deny(ws);
        route.issued ??= new Set();
        if (route.issued.has(id)) return deny(ws);
        if (message.tcp !== undefined && typeof message.tcp !== 'boolean') return deny(ws);
        // 仅控制端可选管理员允许的回退方式。宿主必须后领，且不能指定另一种方式。
        if (isHost && (!route.issued.has(controller) || message.tcp)) return deny(ws);
        const tcp = isHost ? route.tcp : message.tcp === true;
        const grant = directory.activeGrant(controller, host);
        if (grant?.access !== 'original.control') return deny(ws);
        const ticket = issueTurn(tcp, grant.expiresAt, { controller, host, owner: directory.ownerOf(controller) });
        if (!ticket) return deny(ws);
        route.tcp = tcp;
        route.issued.add(id);
        ws.send(JSON.stringify(ticket), () => ws.close());
      } catch { deny(ws); }
    });
  }

  server.on('upgrade', (request, socket, head) => {
    const rawUrl = request.url || '';
    if (basePath && !rawUrl.startsWith(basePath + '/')) return;
    const subUrl = basePath ? rawUrl.slice(basePath.length) : rawUrl;
    if (!subUrl.startsWith('/rendezvous/')) return;
    const role = ({ '/rendezvous/host': 'host', '/rendezvous/data': 'host', '/rendezvous/controller': 'controller' })[subUrl];
    const peer = typeof peerInfo === 'function' ? peerInfo(request) : null;
    const id = typeof peer === 'string' ? peer : peer?.id ?? null;
    const expiresAt = typeof peer === 'object' && peer !== null ? peer.expiresAt : Date.parse(request.socket.getPeerCertificate?.().valid_to);
    const ice = subUrl === '/rendezvous/ice' && !!issueTurn;
    const registered = ice ? directory.devices.has(id) : !!role && validIdentity(id, role);
    if (closed || !registered || request.headers.origin || wss.clients.size >= 128 || !id || !Number.isFinite(expiresAt) || !admit(id, socket)) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'); return;
    }
    wss.handleUpgrade(request, socket, head, (ws) => {
      // 公网出口仅用于自动推荐，和网段摘要一起判断，避免只按相同的私网地址误选异地机器。
      if (role === 'host') ws.wakeNetwork = crypto.createHash('sha256').update(clientIp(request) || 'unknown').digest('hex');
      ws.certificateExpiresAt = expiresAt; ws.alive = true;
      ws.on('pong', () => { ws.alive = true; }); ws.on('error', () => {});
      if (ice) return turnConnected(ws, id);
      if (subUrl === '/rendezvous/data') return dataConnected(ws, id);
      activity(id, request.headers['x-vd-version']);
      ws.on('pong', () => activity(id));
      ws.on('close', () => activity(id));
      if (subUrl === '/rendezvous/host') return hostConnected(ws, id);
      controllerConnected(ws, id);
    });
  });

  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (ws.alive === false || Date.now() > ws.certificateExpiresAt) { ws.terminate(); continue; }
      ws.alive = false; ws.ping();
    }
  }, 30000);
  heartbeat.unref();
  return {
    hosts, wake,
    // 配对中的控制端还不能使用路由。这里和授权检查共用同一份路由，结束即移除。
    isOnline(id) {
      if (hosts.get(id)?.readyState === WebSocket.OPEN) return true;
      for (const route of routes.values()) {
        if (route.controller === id && route.controllerSocket.readyState === WebSocket.OPEN &&
            route.hostSocket?.readyState === WebSocket.OPEN && route.hostControl.readyState === WebSocket.OPEN) return true;
      }
      return false;
    },
    revoke,
    close() {
      closed = true; clearInterval(heartbeat);
      for (const route of routes.values()) endRoute(route);
      for (const ws of wss.clients) ws.terminate();
    }
  };
}

module.exports = { createRendezvous };
