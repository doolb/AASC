'use strict';

const dgram = require('node:dgram');
const crypto = require('node:crypto');
const net = require('node:net');
const { bindingResponse, isLocal } = require('./stun.cjs');
const { requestBudget } = require('./request-limits.cjs');

// RFC 5389 / RFC 5766 常量（零外部依赖，兼容 Node 18.20+，取代外置 coturn）。
const MAGIC_COOKIE = 0x2112a442;
const MSG_BINDING_REQ = 0x0001;
const MSG_ALLOCATE_REQ = 0x0003;
const MSG_ALLOCATE_OK = 0x0103;
const MSG_ALLOCATE_ERR = 0x0113;
const MSG_REFRESH_REQ = 0x0004;
const MSG_REFRESH_OK = 0x0104;
const MSG_REFRESH_ERR = 0x0114;
const MSG_SEND_IND = 0x0016;
const MSG_DATA_IND = 0x0017;
const MSG_CREATE_PERM_REQ = 0x0008;
const MSG_CREATE_PERM_OK = 0x0108;
const MSG_CREATE_PERM_ERR = 0x0118;
const MSG_CHANNEL_BIND_REQ = 0x0009;
const MSG_CHANNEL_BIND_OK = 0x0109;
const MSG_CHANNEL_BIND_ERR = 0x0119;

const ATTR_USERNAME = 0x0006;
const ATTR_MESSAGE_INTEGRITY = 0x0008;
const ATTR_ERROR_CODE = 0x0009;
const ATTR_CHANNEL_NUMBER = 0x000c;
const ATTR_LIFETIME = 0x000d;
const ATTR_XOR_PEER_ADDRESS = 0x0012;
const ATTR_DATA = 0x0013;
const ATTR_REALM = 0x0014;
const ATTR_NONCE = 0x0015;
const ATTR_XOR_RELAYED_ADDRESS = 0x0016;
const ATTR_REQUESTED_TRANSPORT = 0x0019;
const ATTR_XOR_MAPPED_ADDRESS = 0x0020;
const ATTR_FINGERPRINT = 0x8028;

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}

// 内置 SSRF 防护：禁止中转到回环、私网、CGNAT、链路本地/云元数据（169.254.169.254）、组播及未指定地址。
function isDeniedPeerIp(ip) {
  if (net.isIP(ip) === 4) {
    const p = ip.split('.').map(Number);
    if (p[0] === 0 || p[0] === 10 || p[0] === 127) return true;
    if (p[0] === 100 && p[1] >= 64 && p[1] <= 127) return true;
    if (p[0] === 169 && p[1] === 254) return true;
    if (p[0] === 172 && p[1] >= 16 && p[1] <= 31) return true;
    if (p[0] === 192 && p[1] === 168) return true;
    if (p[0] >= 224) return true;
    return false;
  }
  if (net.isIP(ip) === 6) {
    const lower = ip.toLowerCase();
    if (lower === '::' || lower === '::1') return true;
    if (lower.startsWith('::ffff:')) return isDeniedPeerIp(lower.slice(7));
    if (lower.startsWith('fc') || lower.startsWith('fd') || lower.startsWith('fe8') || lower.startsWith('fe9') ||
        lower.startsWith('fea') || lower.startsWith('feb') || lower.startsWith('ff')) return true;
    return false;
  }
  return true;
}

function encodeAttr(type, value) {
  const padded = (value.length + 3) & ~3;
  const buf = Buffer.alloc(4 + padded);
  buf.writeUInt16BE(type, 0);
  buf.writeUInt16BE(value.length, 2);
  value.copy(buf, 4);
  return buf;
}

function encodeXorAddress(type, address, port, txId) {
  let clean = address;
  if (clean.startsWith('::ffff:') && net.isIPv4(clean.slice(7))) clean = clean.slice(7);
  if (net.isIPv4(clean)) {
    const val = Buffer.alloc(8);
    val[0] = 0;
    val[1] = 1; // IPv4
    val.writeUInt16BE((port ^ (MAGIC_COOKIE >>> 16)) & 0xffff, 2);
    const parts = clean.split('.').map(Number);
    const cookieBytes = Buffer.alloc(4);
    cookieBytes.writeUInt32BE(MAGIC_COOKIE, 0);
    for (let i = 0; i < 4; i++) val[4 + i] = parts[i] ^ cookieBytes[i];
    return encodeAttr(type, val);
  }
  throw new Error('unsupported_address_family');
}

function decodeXorAddress(value, txId, allowZeroPort = false) {
  if (value.length < 8) return null;
  const family = value[1];
  const port = (value.readUInt16BE(2) ^ (MAGIC_COOKIE >>> 16)) & 0xffff;
  if ((!allowZeroPort && port < 1) || port > 65535) return null;
  if (family === 1 && value.length === 8) {
    const cookieBytes = Buffer.alloc(4);
    cookieBytes.writeUInt32BE(MAGIC_COOKIE, 0);
    const ip = `${value[4] ^ cookieBytes[0]}.${value[5] ^ cookieBytes[1]}.${value[6] ^ cookieBytes[2]}.${value[7] ^ cookieBytes[3]}`;
    return { address: ip, port };
  }
  return null;
}

function encodeErrorAttr(code, reason) {
  const text = Buffer.from(reason, 'utf8');
  const val = Buffer.alloc(4 + text.length);
  val[2] = Math.floor(code / 100);
  val[3] = code % 100;
  text.copy(val, 4);
  return encodeAttr(ATTR_ERROR_CODE, val);
}

function buildMessage(type, txId, attrs, integrityKey = null) {
  const body = Buffer.concat(attrs);
  const header = Buffer.alloc(20);
  header.writeUInt16BE(type, 0);
  header.writeUInt32BE(MAGIC_COOKIE, 4);
  txId.copy(header, 8, 0, 12);
  let packet = Buffer.concat([header, body]);

  if (integrityKey) {
    packet.writeUInt16BE(packet.length - 20 + 24, 2);
    const hmac = crypto.createHmac('sha1', integrityKey).update(packet).digest();
    packet = Buffer.concat([packet, encodeAttr(ATTR_MESSAGE_INTEGRITY, hmac)]);
  }

  packet.writeUInt16BE(packet.length - 20 + 8, 2);
  const fp = Buffer.alloc(4);
  fp.writeUInt32BE((crc32(packet) ^ 0x5354554e) >>> 0, 0);
  return Buffer.concat([packet, encodeAttr(ATTR_FINGERPRINT, fp)]);
}

function parseStunAttributes(packet) {
  const length = packet.readUInt16BE(2);
  if (length % 4 !== 0 || length + 20 !== packet.length) return null;
  const attrs = [];
  for (let offset = 20; offset < packet.length;) {
    if (offset + 4 > packet.length) return null;
    const type = packet.readUInt16BE(offset);
    const size = packet.readUInt16BE(offset + 2);
    const end = offset + 4 + ((size + 3) & ~3);
    if (end > packet.length) return null;
    attrs.push({ type, offset, size, value: packet.subarray(offset + 4, offset + 4 + size) });
    offset = end;
  }
  return attrs;
}

function verifyIntegrity(packet, attrs, key) {
  const mi = attrs.find(a => a.type === ATTR_MESSAGE_INTEGRITY);
  if (!mi || mi.size !== 20) return false;
  // 按 RFC 5389 §15.4：计算到 MESSAGE-INTEGRITY 之前，长度头改写为包含 MI 的长度。
  const prefix = Buffer.from(packet.subarray(0, mi.offset));
  prefix.writeUInt16BE(mi.offset - 20 + 24, 2);
  const expected = crypto.createHmac('sha1', key).update(prefix).digest();
  return crypto.timingSafeEqual(expected, mi.value);
}

// Relay 内置轻量 STUN + TURN（RFC 5766）中转服务：共用入口 UDP 端口，支持撤权即时销毁。
async function createTurnServer(config) {
  const listen = config.listen ?? '127.0.0.1';
  const port = config.port ?? 0;
  const realm = config.realm ?? 'c.aasc.us';
  const publicIp = config.publicIp ?? (net.isIPv4(listen) && listen !== '0.0.0.0' ? listen : '127.0.0.1');
  const minPort = config.minPort ?? 0;
  const maxPort = config.maxPort ?? 0;
  const maxAllocations = config.maxAllocations ?? 64;
  const maxPerUser = config.maxPerUser ?? 4;
  const allowLocalPeers = Boolean(config.allowLocalPeers);
  const readSecret = config.readSecret; // () => string
  const clock = config.clock ?? Date.now;
  if (typeof readSecret !== 'function') throw new Error('invalid_turn_secret');
  if (!net.isIPv4(publicIp)) throw new Error('invalid_turn_config');
  if (minPort !== 0 && (!Number.isInteger(minPort) || !Number.isInteger(maxPort) || minPort < 1024 || maxPort > 65535 || minPort > maxPort)) {
    throw new Error('invalid_turn_config');
  }

  const nonceSecret = crypto.randomBytes(32);
  const packetLimit = requestBudget(400, 4000);
  const allocationsByClient = new Map(); // "ip:port" -> allocation
  const allocationsByRelayPort = new Map(); // relayPort -> allocation
  const usernameMeta = new Map(); // username -> { owner, controller, host, expiresAt }
  const revokedUsernames = new Set();

  function makeNonce(nowMs) {
    const bucket = Math.floor(nowMs / 1000 / 300);
    const sig = crypto.createHmac('sha256', nonceSecret).update(String(bucket)).digest('hex').slice(0, 24);
    return `${bucket}.${sig}`;
  }

  function validNonce(nonce, nowMs) {
    if (typeof nonce !== 'string' || !/^\d+\.[0-9a-f]{24}$/.test(nonce)) return false;
    const [bucketStr, sig] = nonce.split('.');
    const bucket = Number(bucketStr);
    const current = Math.floor(nowMs / 1000 / 300);
    if (!Number.isSafeInteger(bucket) || Math.abs(current - bucket) > 1) return false;
    const expected = crypto.createHmac('sha256', nonceSecret).update(String(bucket)).digest('hex').slice(0, 24);
    return crypto.timingSafeEqual(Buffer.from(sig, 'ascii'), Buffer.from(expected, 'ascii'));
  }

  function longTermKey(username) {
    const secret = readSecret();
    const password = crypto.createHmac('sha1', secret).update(username).digest('base64');
    return crypto.createHash('md5').update(`${username}:${realm}:${password}`, 'utf8').digest();
  }

  function destroyAllocation(alloc) {
    if (alloc.closed) return;
    alloc.closed = true;
    allocationsByClient.delete(alloc.clientKey);
    allocationsByRelayPort.delete(alloc.relayPort);
    try { alloc.relaySocket.close(); } catch {}
  }

  async function bindRelaySocket() {
    if (minPort === 0) {
      const sock = dgram.createSocket('udp4');
      await new Promise((resolve, reject) => {
        sock.once('error', reject);
        sock.bind(0, listen === '::' ? '0.0.0.0' : listen, () => { sock.removeListener('error', reject); resolve(); });
      });
      return sock;
    }
    const span = maxPort - minPort + 1;
    const start = crypto.randomInt(span);
    for (let i = 0; i < span; i++) {
      const candidate = minPort + ((start + i) % span);
      if (allocationsByRelayPort.has(candidate)) continue;
      const sock = dgram.createSocket('udp4');
      try {
        await new Promise((resolve, reject) => {
          sock.once('error', reject);
          sock.bind(candidate, listen === '::' ? '0.0.0.0' : listen, () => { sock.removeListener('error', reject); resolve(); });
        });
        return sock;
      } catch {
        try { sock.close(); } catch {}
      }
    }
    throw new Error('no_relay_port');
  }

  function peerAllowed(ip) {
    if (!net.isIPv4(ip)) return false;
    if (allowLocalPeers) return true;
    return !isDeniedPeerIp(ip);
  }

  function authenticate(packet, attrs, nowMs) {
    const userAttr = attrs.find(a => a.type === ATTR_USERNAME);
    const realmAttr = attrs.find(a => a.type === ATTR_REALM);
    const nonceAttr = attrs.find(a => a.type === ATTR_NONCE);
    if (!userAttr || !realmAttr || !nonceAttr) return { error: 401, reason: 'Unauthorized' };
    const username = userAttr.value.toString('utf8');
    const reqRealm = realmAttr.value.toString('utf8');
    const nonce = nonceAttr.value.toString('utf8');
    if (reqRealm !== realm) return { error: 401, reason: 'Unauthorized' };
    if (!validNonce(nonce, nowMs)) return { error: 438, reason: 'Stale Nonce' };
    if (revokedUsernames.has(username)) return { error: 401, reason: 'Unauthorized' };
    const colon = username.indexOf(':');
    const expiry = colon > 0 ? Number(username.slice(0, colon)) : 0;
    if (!Number.isSafeInteger(expiry) || expiry * 1000 <= nowMs) return { error: 401, reason: 'Unauthorized' };
    let key;
    try { key = longTermKey(username); } catch { return { error: 401, reason: 'Unauthorized' }; }
    if (!verifyIntegrity(packet, attrs, key)) return { error: 401, reason: 'Unauthorized' };
    return { username, key, expiryMs: expiry * 1000 };
  }

  const mainSocket = dgram.createSocket('udp4');

  function sendToPeer(alloc, peerIp, peerPort, payload) {
    // 同一内置 TURN 服务器上的双端中继直接内存桥接，规避云主机 EIP 回环发卡失败。
    if (peerIp === publicIp) {
      const targetAlloc = allocationsByRelayPort.get(peerPort);
      if (targetAlloc && !targetAlloc.closed) {
        deliverFromPeer(targetAlloc, publicIp, alloc.relayPort, payload);
        return;
      }
    }
    alloc.relaySocket.send(payload, peerPort, peerIp);
  }

  function deliverFromPeer(alloc, peerIp, peerPort, payload) {
    const nowMs = clock();
    const permExp = alloc.permissions.get(peerIp);
    if (!permExp || permExp <= nowMs) return;
    const peerKey = `${peerIp}:${peerPort}`;
    const channel = alloc.peerToChannel.get(peerKey);
    if (channel !== undefined && alloc.channelExpiry.get(channel) > nowMs) {
      const frame = Buffer.alloc(4 + payload.length);
      frame.writeUInt16BE(channel, 0);
      frame.writeUInt16BE(payload.length, 2);
      payload.copy(frame, 4);
      mainSocket.send(frame, alloc.clientPort, alloc.clientIp);
      return;
    }
    const txId = crypto.randomBytes(12);
    const ind = buildMessage(MSG_DATA_IND, txId, [
      encodeXorAddress(ATTR_XOR_PEER_ADDRESS, peerIp, peerPort, txId),
      encodeAttr(ATTR_DATA, payload)
    ]);
    mainSocket.send(ind, alloc.clientPort, alloc.clientIp);
  }

  mainSocket.on('message', async (packet, rinfo) => {
    const clientIp = rinfo.address;
    const clientPort = rinfo.port;
    const clientKey = `${clientIp}:${clientPort}`;
    const nowMs = clock();

    // 快速路径：ChannelData（首字节 0x40..0x7F）
    if (packet.length >= 4 && (packet[0] & 0xc0) === 0x40) {
      const alloc = allocationsByClient.get(clientKey);
      if (!alloc || alloc.closed || alloc.expiresAt <= nowMs) return;
      const channel = packet.readUInt16BE(0);
      const len = packet.readUInt16BE(2);
      if (len + 4 > packet.length || len > 1600) return;
      if ((alloc.channelExpiry.get(channel) ?? 0) <= nowMs) return;
      const peer = alloc.channelToPeer.get(channel);
      if (!peer || !alloc.byteBudget(alloc.username, len)) return;
      sendToPeer(alloc, peer.address, peer.port, packet.subarray(4, 4 + len));
      return;
    }

    if (packet.length < 20 || (packet[0] & 0xc0) !== 0 || packet.readUInt32BE(4) !== MAGIC_COOKIE) return;
    const msgType = packet.readUInt16BE(0);
    const txId = Buffer.from(packet.subarray(8, 20));

    // 标准 STUN Binding 请求直接复用现有逻辑响应
    if (msgType === MSG_BINDING_REQ) {
      if (!packetLimit(clientIp)) return;
      const resp = bindingResponse(packet, rinfo);
      if (resp) mainSocket.send(resp, clientPort, clientIp);
      return;
    }

    const attrs = parseStunAttributes(packet);
    if (!attrs) return;

    // Send Indication（无回复，按已授权分配与权限转发）
    if (msgType === MSG_SEND_IND) {
      const alloc = allocationsByClient.get(clientKey);
      if (!alloc || alloc.closed || alloc.expiresAt <= nowMs) return;
      const peerAttr = attrs.find(a => a.type === ATTR_XOR_PEER_ADDRESS);
      const dataAttr = attrs.find(a => a.type === ATTR_DATA);
      if (!peerAttr || !dataAttr || dataAttr.value.length > 1600) return;
      const peer = decodeXorAddress(peerAttr.value, txId);
      if (!peer || !peerAllowed(peer.address)) return;
      if ((alloc.permissions.get(peer.address) ?? 0) <= nowMs) return;
      if (!alloc.byteBudget(alloc.username, dataAttr.value.length)) return;
      sendToPeer(alloc, peer.address, peer.port, dataAttr.value);
      return;
    }

    if (!packetLimit(clientIp)) return;

    const errType = msgType === MSG_ALLOCATE_REQ ? MSG_ALLOCATE_ERR
      : msgType === MSG_REFRESH_REQ ? MSG_REFRESH_ERR
      : msgType === MSG_CREATE_PERM_REQ ? MSG_CREATE_PERM_ERR
      : msgType === MSG_CHANNEL_BIND_REQ ? MSG_CHANNEL_BIND_ERR : null;
    if (errType === null) return;

    const auth = authenticate(packet, attrs, nowMs);
    if (auth.error) {
      const errAttrs = [
        encodeErrorAttr(auth.error, auth.reason),
        encodeAttr(ATTR_REALM, Buffer.from(realm, 'utf8')),
        encodeAttr(ATTR_NONCE, Buffer.from(makeNonce(nowMs), 'utf8'))
      ];
      mainSocket.send(buildMessage(errType, txId, errAttrs), clientPort, clientIp);
      return;
    }

    if (msgType === MSG_ALLOCATE_REQ) {
      const transportAttr = attrs.find(a => a.type === ATTR_REQUESTED_TRANSPORT);
      if (!transportAttr || transportAttr.size !== 4 || transportAttr.value[0] !== 17) {
        mainSocket.send(buildMessage(MSG_ALLOCATE_ERR, txId, [encodeErrorAttr(442, 'Unsupported Transport Protocol')], auth.key), clientPort, clientIp);
        return;
      }
      if (allocationsByClient.has(clientKey)) {
        mainSocket.send(buildMessage(MSG_ALLOCATE_ERR, txId, [encodeErrorAttr(437, 'Allocation Mismatch')], auth.key), clientPort, clientIp);
        return;
      }
      const userCount = [...allocationsByClient.values()].filter(a => a.username === auth.username).length;
      if (allocationsByClient.size >= maxAllocations || userCount >= maxPerUser) {
        mainSocket.send(buildMessage(MSG_ALLOCATE_ERR, txId, [encodeErrorAttr(486, 'Allocation Quota Reached')], auth.key), clientPort, clientIp);
        return;
      }
      const lifetimeAttr = attrs.find(a => a.type === ATTR_LIFETIME);
      const requestedLife = lifetimeAttr && lifetimeAttr.size === 4 ? lifetimeAttr.value.readUInt32BE(0) : 600;
      const lifeSec = Math.max(60, Math.min(600, requestedLife, Math.floor((auth.expiryMs - nowMs) / 1000)));
      if (lifeSec <= 0) {
        mainSocket.send(buildMessage(MSG_ALLOCATE_ERR, txId, [encodeErrorAttr(401, 'Unauthorized')], auth.key), clientPort, clientIp);
        return;
      }
      let relaySocket;
      try { relaySocket = await bindRelaySocket(); }
      catch {
        mainSocket.send(buildMessage(MSG_ALLOCATE_ERR, txId, [encodeErrorAttr(508, 'Insufficient Capacity')], auth.key), clientPort, clientIp);
        return;
      }
      const relayPort = relaySocket.address().port;
      const alloc = {
        clientKey, clientIp, clientPort,
        username: auth.username,
        meta: usernameMeta.get(auth.username) ?? null,
        relaySocket, relayPort,
        expiresAt: nowMs + lifeSec * 1000,
        permissions: new Map(),
        channelToPeer: new Map(),
        peerToChannel: new Map(),
        channelExpiry: new Map(),
        byteBudget: requestBudget(4 * 1024 * 1024, 16 * 1024 * 1024),
        closed: false
      };
      relaySocket.on('error', () => destroyAllocation(alloc));
      relaySocket.on('message', (payload, peerInfo) => {
        if (alloc.closed || alloc.expiresAt <= clock()) return;
        deliverFromPeer(alloc, peerInfo.address, peerInfo.port, payload);
      });
      allocationsByClient.set(clientKey, alloc);
      allocationsByRelayPort.set(relayPort, alloc);
      const lifeBuf = Buffer.alloc(4);
      lifeBuf.writeUInt32BE(lifeSec, 0);
      const ok = buildMessage(MSG_ALLOCATE_OK, txId, [
        encodeXorAddress(ATTR_XOR_RELAYED_ADDRESS, publicIp, relayPort, txId),
        encodeAttr(ATTR_LIFETIME, lifeBuf),
        encodeXorAddress(ATTR_XOR_MAPPED_ADDRESS, clientIp, clientPort, txId)
      ], auth.key);
      mainSocket.send(ok, clientPort, clientIp);
      return;
    }

    const alloc = allocationsByClient.get(clientKey);
    if (!alloc || alloc.closed || alloc.username !== auth.username) {
      mainSocket.send(buildMessage(errType, txId, [encodeErrorAttr(437, 'Allocation Mismatch')], auth.key), clientPort, clientIp);
      return;
    }

    if (msgType === MSG_REFRESH_REQ) {
      const lifetimeAttr = attrs.find(a => a.type === ATTR_LIFETIME);
      const requestedLife = lifetimeAttr && lifetimeAttr.size === 4 ? lifetimeAttr.value.readUInt32BE(0) : 600;
      const lifeSec = requestedLife === 0 ? 0 : Math.max(60, Math.min(600, requestedLife, Math.floor((auth.expiryMs - nowMs) / 1000)));
      if (lifeSec === 0) destroyAllocation(alloc);
      else alloc.expiresAt = nowMs + lifeSec * 1000;
      const lifeBuf = Buffer.alloc(4);
      lifeBuf.writeUInt32BE(lifeSec, 0);
      mainSocket.send(buildMessage(MSG_REFRESH_OK, txId, [encodeAttr(ATTR_LIFETIME, lifeBuf)], auth.key), clientPort, clientIp);
      return;
    }

    if (msgType === MSG_CREATE_PERM_REQ) {
      const peerAttrs = attrs.filter(a => a.type === ATTR_XOR_PEER_ADDRESS);
      if (peerAttrs.length === 0 || peerAttrs.length > 8) {
        mainSocket.send(buildMessage(MSG_CREATE_PERM_ERR, txId, [encodeErrorAttr(400, 'Bad Request')], auth.key), clientPort, clientIp);
        return;
      }
      const ips = [];
      for (const pa of peerAttrs) {
        // RFC 5766 §9.1：CreatePermission 的 XOR-PEER-ADDRESS 忽略端口，客户端（如 SIPSorcery）通常填 0。
        const peer = decodeXorAddress(pa.value, txId, true);
        if (!peer || !peerAllowed(peer.address)) {
          mainSocket.send(buildMessage(MSG_CREATE_PERM_ERR, txId, [encodeErrorAttr(403, 'Forbidden IP')], auth.key), clientPort, clientIp);
          return;
        }
        ips.push(peer.address);
      }
      for (const ip of ips) alloc.permissions.set(ip, nowMs + 300 * 1000);
      mainSocket.send(buildMessage(MSG_CREATE_PERM_OK, txId, [], auth.key), clientPort, clientIp);
      return;
    }

    if (msgType === MSG_CHANNEL_BIND_REQ) {
      const chAttr = attrs.find(a => a.type === ATTR_CHANNEL_NUMBER);
      const peerAttr = attrs.find(a => a.type === ATTR_XOR_PEER_ADDRESS);
      if (!chAttr || chAttr.size !== 4 || !peerAttr) {
        mainSocket.send(buildMessage(MSG_CHANNEL_BIND_ERR, txId, [encodeErrorAttr(400, 'Bad Request')], auth.key), clientPort, clientIp);
        return;
      }
      const channel = chAttr.value.readUInt16BE(0);
      const peer = decodeXorAddress(peerAttr.value, txId);
      if (channel < 0x4000 || channel > 0x7fff || !peer) {
        mainSocket.send(buildMessage(MSG_CHANNEL_BIND_ERR, txId, [encodeErrorAttr(400, 'Bad Request')], auth.key), clientPort, clientIp);
        return;
      }
      if (!peerAllowed(peer.address)) {
        mainSocket.send(buildMessage(MSG_CHANNEL_BIND_ERR, txId, [encodeErrorAttr(403, 'Forbidden IP')], auth.key), clientPort, clientIp);
        return;
      }
      const peerKey = `${peer.address}:${peer.port}`;
      alloc.permissions.set(peer.address, nowMs + 300 * 1000);
      alloc.channelToPeer.set(channel, peer);
      alloc.peerToChannel.set(peerKey, channel);
      alloc.channelExpiry.set(channel, nowMs + 600 * 1000);
      mainSocket.send(buildMessage(MSG_CHANNEL_BIND_OK, txId, [], auth.key), clientPort, clientIp);
    }
  });

  await new Promise((resolve, reject) => {
    mainSocket.once('error', reject);
    mainSocket.bind(port, listen, () => { mainSocket.removeListener('error', reject); resolve(); });
  });

  const reaper = setInterval(() => {
    const nowMs = clock();
    for (const alloc of [...allocationsByClient.values()]) {
      if (alloc.expiresAt <= nowMs) destroyAllocation(alloc);
    }
    for (const [user, meta] of usernameMeta) {
      if (meta.expiresAt * 1000 <= nowMs) {
        usernameMeta.delete(user);
        revokedUsernames.delete(user);
      }
    }
  }, 5000);
  reaper.unref();

  return {
    address: mainSocket.address(),
    registerCredential(username, meta) {
      usernameMeta.set(username, meta);
    },
    // 撤权或停用账号时毫秒级销毁对应 TURN 分配并拉黑该用户名。
    revoke({ identity, host, owner } = {}) {
      for (const [user, meta] of usernameMeta) {
        const matchOwner = owner && meta.owner === owner;
        const matchId = identity && (meta.controller === identity || meta.host === identity) && (!host || meta.host === host);
        if (matchOwner || matchId) revokedUsernames.add(user);
      }
      for (const alloc of [...allocationsByClient.values()]) {
        const meta = alloc.meta ?? usernameMeta.get(alloc.username);
        if (!meta) continue;
        const matchOwner = owner && meta.owner === owner;
        const matchId = identity && (meta.controller === identity || meta.host === identity) && (!host || meta.host === host);
        if (matchOwner || matchId) destroyAllocation(alloc);
      }
    },
    activeCount() { return allocationsByClient.size; },
    async close() {
      clearInterval(reaper);
      for (const alloc of [...allocationsByClient.values()]) destroyAllocation(alloc);
      await new Promise(resolve => mainSocket.close(resolve));
    }
  };
}

module.exports = { createTurnServer, isDeniedPeerIp, buildMessage, encodeXorAddress, encodeAttr, parseStunAttributes };
