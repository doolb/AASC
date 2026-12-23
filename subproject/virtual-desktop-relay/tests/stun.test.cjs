'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const dgram = require('node:dgram');
const { once } = require('node:events');
const { bindingResponse, addressBytes, isLocal, createStunServer, crc32 } = require('../src/stun.cjs');

function request() {
  const packet = Buffer.alloc(20);
  packet.writeUInt16BE(1, 0);
  packet.writeUInt32BE(0x2112a442, 4);
  Buffer.from('0102030405060708090a0b0c', 'hex').copy(packet, 8);
  return packet;
}

test('STUN Binding 保留事务并正确编码 IPv4 和 IPv6 映射', () => {
  const input = request();
  const ipv4 = bindingResponse(input, { address: '192.168.1.4', port: 12345 });
  assert.equal(ipv4.readUInt16BE(0), 0x0101);
  assert.equal(ipv4.readUInt16BE(2), 12);
  assert.deepEqual(ipv4.subarray(8, 20), input.subarray(8, 20));
  assert.equal(ipv4.readUInt16BE(26) ^ 0x2112, 12345);
  assert.deepEqual(Buffer.from(ipv4.subarray(28).map((value, i) => value ^ input[4 + i])), Buffer.from([192, 168, 1, 4]));
  const ipv6 = bindingResponse(input, { address: 'fd00::1234', port: 20000 });
  assert.equal(ipv6.readUInt16BE(2), 24);
  const mask = input.subarray(4, 20);
  assert.deepEqual(Buffer.from(ipv6.subarray(28).map((value, i) => value ^ mask[i])), addressBytes('fd00::1234').bytes);
  assert.equal(addressBytes('::ffff:192.168.1.4').family, 1);
});

test('STUN 拒绝截断、错误 cookie、非法属性和非 Binding 请求', () => {
  const remote = { address: '127.0.0.1', port: 1 };
  assert.equal(bindingResponse(Buffer.alloc(19), remote), null);
  const badCookie = request(); badCookie[4] = 0;
  assert.equal(bindingResponse(badCookie, remote), null);
  const badType = request(); badType.writeUInt16BE(3, 0);
  assert.equal(bindingResponse(badType, remote), null);
  const badLength = request(); badLength.writeUInt16BE(4, 2);
  assert.equal(bindingResponse(badLength, remote), null);
  const required = Buffer.concat([request(), Buffer.from([0, 6, 0, 0])]); required.writeUInt16BE(4, 2);
  assert.equal(bindingResponse(required, remote), null);
  const withFingerprint = Buffer.concat([request(), Buffer.from([0x80, 0x28, 0, 4, 0, 0, 0, 0])]);
  withFingerprint.writeUInt16BE(8, 2);
  withFingerprint.writeUInt32BE((crc32(withFingerprint.subarray(0, 20)) ^ 0x5354554e) >>> 0, 24);
  assert.ok(bindingResponse(withFingerprint, remote));
  withFingerprint[27] ^= 1;
  assert.equal(bindingResponse(withFingerprint, remote), null);
  assert.equal(isLocal('8.8.8.8'), false);
  assert.equal(isLocal('127.0.0.1'), true);
  assert.equal(isLocal('fd00::1'), true);
});

test('真实 UDP Binding 请求返回发送端端口，服务退出释放端口', async () => {
  const server = await createStunServer('127.0.0.1', 0);
  const client = dgram.createSocket('udp4');
  try {
    await new Promise((resolve) => client.bind(0, '127.0.0.1', resolve));
    const incoming = once(client, 'message');
    client.send(request(), server.address.port, '127.0.0.1');
    const [packet] = await incoming;
    assert.equal(packet.readUInt16BE(26) ^ 0x2112, client.address().port);
    assert.deepEqual(packet.subarray(8, 20), request().subarray(8, 20));
  } finally { client.close(); await server.close(); }
});

test('IPv6 回环 UDP Binding 真实映射和关闭', async t => {
  let server;
  try { server=await createStunServer('::1',0); }
  catch(error){
    if(!['EAFNOSUPPORT','EADDRNOTAVAIL'].includes(error.code))throw error;
    t.skip('环境未启用 IPv6 回环');return;
  }
  const socket=dgram.createSocket('udp6');
  try {
    socket.bind(0,'::1');await once(socket,'listening');
    const incoming=once(socket,'message',{signal:AbortSignal.timeout(4000)});
    socket.send(request(),server.address.port,'::1');
    const [packet]=await incoming;
    assert.equal(packet[25],2);
    assert.equal(packet.readUInt16BE(26)^0x2112,socket.address().port);
    assert.deepEqual(packet,bindingResponse(request(),{address:'::1',port:socket.address().port}));
  }finally{socket.close();await server.close();}
});
