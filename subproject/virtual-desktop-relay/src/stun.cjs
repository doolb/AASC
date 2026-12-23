'use strict';

const { requestBudget } = require('./request-limits.cjs');

const dgram = require('node:dgram');
const net = require('node:net');

const COOKIE = 0x2112a442;

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function addressBytes(address) {
  const clean = address.split('%')[0];
  if (net.isIP(clean) === 4) return { family: 1, bytes: Buffer.from(clean.split('.').map(Number)) };
  if (net.isIP(clean) !== 6) throw new Error('invalid_address');
  // 将 IPv4 嵌入写法统一转换为两个十六进制段，再展开压缩零段。
  const expanded = clean.replace(/(\d+\.\d+\.\d+\.\d+)$/, (value) => {
    const b = value.split('.').map(Number);
    return `${((b[0] << 8) | b[1]).toString(16)}:${((b[2] << 8) | b[3]).toString(16)}`;
  });
  const parts = expanded.split('::');
  const left = parts[0] ? parts[0].split(':') : [];
  const right = parts[1] ? parts[1].split(':') : [];
  const zeroes = parts.length === 2 ? 8 - left.length - right.length : 0;
  const words = [...left, ...Array(zeroes).fill('0'), ...right];
  if (words.length !== 8) throw new Error('invalid_address');
  const bytes = Buffer.alloc(16);
  words.forEach((word, index) => bytes.writeUInt16BE(parseInt(word, 16), index * 2));
  // 双栈套接字收到的 IPv4 映射地址按 IPv4 编码。
  if (bytes.subarray(0, 12).equals(Buffer.from('00000000000000000000ffff', 'hex'))) return { family: 1, bytes: bytes.subarray(12) };
  return { family: 2, bytes };
}

function isLocal(address) {
  const value = addressBytes(address);
  const b = value.bytes;
  if (value.family === 1) return b[0] === 127 || b[0] === 10 || (b[0] === 172 && b[1] >= 16 && b[1] <= 31) || (b[0] === 192 && b[1] === 168) || (b[0] === 169 && b[1] === 254);
  return b.equals(Buffer.from('00000000000000000000000000000001', 'hex')) || (b[0] & 0xfe) === 0xfc || (b[0] === 0xfe && (b[1] & 0xc0) === 0x80);
}

function bindingResponse(packet, remote) {
  if (packet.length < 20 || packet.length > 1200 || packet.readUInt16BE(0) !== 1 || packet.readUInt32BE(4) !== COOKIE) return null;
  const length = packet.readUInt16BE(2);
  if (length % 4 || length + 20 !== packet.length || remote.port < 1 || remote.port > 65535) return null;
  for (let offset = 20; offset < packet.length;) {
    if (offset + 4 > packet.length) return null;
    const type = packet.readUInt16BE(offset);
    const size = packet.readUInt16BE(offset + 2);
    const end = offset + 4 + ((size + 3) & ~3);
    if (end > packet.length || type < 0x8000) return null;
    if (type === 0x8028 && (size !== 4 || end !== packet.length || packet.readUInt32BE(offset + 4) !== ((crc32(packet.subarray(0, offset)) ^ 0x5354554e) >>> 0))) return null;
    offset = end;
  }
  const value = addressBytes(remote.address);
  const size = value.family === 1 ? 8 : 20;
  const reply = Buffer.alloc(24 + size);
  reply.writeUInt16BE(0x0101, 0);
  reply.writeUInt16BE(4 + size, 2);
  reply.writeUInt32BE(COOKIE, 4);
  packet.copy(reply, 8, 8, 20);
  reply.writeUInt16BE(0x0020, 20);
  reply.writeUInt16BE(size, 22);
  reply[25] = value.family;
  reply.writeUInt16BE(remote.port ^ (COOKIE >>> 16), 26);
  const mask = Buffer.concat([packet.subarray(4, 8), packet.subarray(8, 20)]);
  for (let i = 0; i < value.bytes.length; i++) reply[28 + i] = value.bytes[i] ^ mask[i];
  return reply;
}

async function createStunServer(address, port, allowPublic = false) {
  const family = net.isIP(address);
  if (!family || (!allowPublic && !isLocal(address)) || !Number.isInteger(port) || port < 0 || port > 65535) throw new Error('invalid_stun_bind');
  const socket = dgram.createSocket(family === 4 ? 'udp4' : 'udp6');
  const permit = requestBudget(30, 200);
  socket.on('message', (packet, remote) => {
    if ((!allowPublic && !isLocal(remote.address)) || !permit(remote.address)) return;
    const response = bindingResponse(packet, remote);
    if (response) socket.send(response, remote.port, remote.address, () => {});
  });
  await new Promise((resolve, reject) => { socket.once('error', reject); socket.bind(port, address, resolve); });
  // 接管错误事件，关闭服务由调用者控制；不能因畸形 UDP 报文中止进程。
  socket.on('error', () => {});
  return { address: socket.address(), close: () => new Promise((resolve) => socket.close(resolve)) };
}

module.exports = { addressBytes, isLocal, bindingResponse, createStunServer, crc32 };
