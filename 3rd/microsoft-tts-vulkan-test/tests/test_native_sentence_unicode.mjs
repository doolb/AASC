import {test} from 'node:test';import assert from 'node:assert/strict';import {parseNativeSentenceUnicode as parse} from '../native_sentence_unicode.mjs';
function fixture(){const pool=Buffer.from('甲\0乙\0','utf16le'),bytes=Buffer.alloc(4+32+pool.length);bytes.writeUInt32LE(2);for(const [index,code,flags]of [[0,65,1],[1,0xd83dde00,4]]){const start=4+index*16;bytes.writeUInt32LE(code,start);bytes.writeUInt16LE(flags,start+4);bytes.writeUInt32LE(0,start+8);bytes.writeUInt32LE(4,start+12);}pool.copy(bytes,36);return bytes;}
test('码点属性按原标志和双字符串查询，包含补充平面并隔离外部缓冲修改',()=>{
 const bytes=fixture(),value=parse(bytes);bytes.fill(0);assert.equal(value.count,2);assert.equal(value.query(65).flags,1);assert.equal(value.query(65).primary,'甲');assert.equal(value.query(0xd83dde00).secondary,'乙');assert.equal(value.query(0x1f600),null);assert.equal(value.query(66),null);assert.ok(Object.isFrozen(value.query(65)));assert.throws(()=>value.query(0x100000000));
});
test('资源计数、记录顺序、保留字段、池偏移和缺终止符都不得猜测恢复',()=>{
 for(const change of [b=>b.writeUInt32LE(65537),b=>b.writeUInt32LE(65,20),b=>b.writeUInt32LE(0x110000,4),b=>b.writeUInt16LE(1,10),b=>b.writeUInt32LE(1,12),b=>b.writeUInt32LE(999,16),b=>b.writeUInt16LE(1,b.length-2)]){const bytes=fixture();change(bytes);assert.throws(()=>parse(bytes));}
 assert.throws(()=>parse(fixture().subarray(0,-1)));
});
