'use strict';

const crypto = require('node:crypto');
const { WebSocketServer, WebSocket, createWebSocketStream } = require('ws');
const { fingerprint } = require('./directory.cjs');

// Relay 只配对已授权的设备并转发内层 TLS 字节，不解析信令或接收目标地址。
function createRendezvous(server, directory, peerId) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 65536, perMessageDeflate: false });
  const hosts = new Map();
  const routes = new Map();
  const busy = new Map();
  let closed = false;

  function endRoute(route) {
    if (route.ended) return;
    route.ended = true;
    clearTimeout(route.timer);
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

  function validIdentity(id, role) { return directory.devices.get(id)?.role === role; }
  function allowed(controller, host) { return validIdentity(controller, 'controller') && validIdentity(host, 'host') && directory.grants.has(`${controller}:${host}`); }
  function deny(ws) { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'route.error', error: 'unavailable' }), () => ws.close(1008)); }
  function parse(buffer, binary, expected) {
    if (binary || buffer.length > 2048) throw new Error('invalid_message');
    const message = JSON.parse(buffer.toString('utf8'));
    if (!message || Array.isArray(message) || typeof message !== 'object' || message.type !== expected) throw new Error('invalid_message');
    return message;
  }

  function hostConnected(ws, id) {
    const previous = hosts.get(id);
    if (previous && previous !== ws) { const route = busy.get(id); if (route) endRoute(route); previous.terminate(); }
    hosts.set(id, ws);
    ws.send(JSON.stringify({ type: 'route.host.ready' }));
    ws.on('message', () => ws.close(1008, 'invalid_message'));
    ws.on('close', () => {
      if (hosts.get(id) !== ws) return;
      hosts.delete(id);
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
        if (!allowed(id, host) || !hostControl || hostControl.readyState !== WebSocket.OPEN || busy.has(host) || routes.size >= 64) { deny(ws); return; }
        const route = { id: crypto.randomBytes(32).toString('hex'), host, controller: id, controllerSocket: ws, hostControl, ended: false };
        route.timer = setTimeout(() => endRoute(route), 10000);
        routes.set(route.id, route); busy.set(host, route);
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
        if (!route || route.host !== host || route.hostSocket || route.ended || hosts.get(host) !== route.hostControl || !allowed(route.controller, host)) { deny(ws); return; }
        route.hostSocket = ws; clearTimeout(route.timer);
        route.controllerSocket.removeAllListeners('message');
        route.controllerSocket.send(JSON.stringify({ type: 'route.ready' }));
        ws.send(JSON.stringify({ type: 'route.ready' }));
        const left = route.left = createWebSocketStream(route.controllerSocket, { readableHighWaterMark: 65536, writableHighWaterMark: 65536 });
        const right = route.right = createWebSocketStream(ws, { readableHighWaterMark: 65536, writableHighWaterMark: 65536 });
        const invalid = (_, binaryFrame) => { if (!binaryFrame) endRoute(route); };
        route.controllerSocket.on('message', invalid); ws.on('message', invalid);
        left.on('error', () => endRoute(route)); right.on('error', () => endRoute(route));
        left.on('close', () => endRoute(route)); right.on('close', () => endRoute(route));
        ws.on('close', () => endRoute(route));
        left.pipe(right); right.pipe(left);
      } catch { deny(ws); }
    };
    ws.on('message', first); ws.on('close', () => clearTimeout(deadline));
  }

  server.on('upgrade', (request, socket, head) => {
    if (!request.url?.startsWith('/rendezvous/')) return;
    const role = ({ '/rendezvous/host': 'host', '/rendezvous/data': 'host', '/rendezvous/controller': 'controller' })[request.url];
    const id = peerId(request.socket);
    if (closed || !role || request.headers.origin || wss.clients.size >= 128 || !id || !validIdentity(id, role)) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'); return;
    }
    const expiresAt = Date.parse(request.socket.getPeerCertificate().valid_to);
    wss.handleUpgrade(request, socket, head, (ws) => {
      ws.certificateExpiresAt = expiresAt; ws.alive = true;
      ws.on('pong', () => { ws.alive = true; }); ws.on('error', () => {});
      if (request.url === '/rendezvous/host') hostConnected(ws, id);
      else if (request.url === '/rendezvous/data') dataConnected(ws, id);
      else controllerConnected(ws, id);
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
    revoke,
    close() {
      closed = true; clearInterval(heartbeat);
      for (const route of routes.values()) endRoute(route);
      for (const ws of wss.clients) ws.terminate();
    }
  };
}

module.exports = { createRendezvous };
