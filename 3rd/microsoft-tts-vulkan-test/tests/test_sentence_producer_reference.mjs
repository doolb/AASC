/** 实际生产器参考拒绝坏范围、缺尾部及采集失败，不依赖模型。 */
import test from 'node:test';import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {parseSentenceProducerReference,parseSentenceProducerNodes,readSentenceProducerReference} from '../sentence_producer_reference.mjs';
const sample='call=1 status=0 output=1 afterSame=1\n0 1 0 0 12 0 1\n1 1 0 0 12 6 0\ncomplete=1\n';
test('原生产器参考保留两个模式、游标及完整结束行',()=>{
 const result=parseSentenceProducerReference(sample,1);assert.equal(result.before.oldInterface,1);assert.equal(result.after.offset,6);assert.equal(result.before.alternate,0);
 for(const raw of [sample.slice(0,-1),sample.replace('call=1','call=2'),sample.replace('12 6 0','12 13 0'),sample.replace('0 1 0 0 12','0 1 0 65 12'),sample.replace('status=0','status=2147483648'),sample.replace('complete=1','complete=0')])assert.throws(()=>parseSentenceProducerReference(raw,1));
});
test('零调用、半文件、缺编号及残留参考不得计为生产器通过',()=>{
 const directory=fs.mkdtempSync(path.join(os.tmpdir(),'aasc-tts-producer-'));
 const manifest=value=>fs.writeFileSync(path.join(directory,'capture-complete.json'),JSON.stringify({sentenceProducerTrace:value}));
 try{
  manifest({calls:1,saved:1,failed:0});fs.writeFileSync(path.join(directory,'sentence-producer-1.txt'),sample);
  fs.writeFileSync(path.join(directory,'sentence-producer-nodes-1.txt'),`version=1\nnode 0 0 12 0 ${'0041'.repeat(12)}\nafter=0 complete=1\n`);
  fs.writeFileSync(path.join(directory,'sentence-producer-interface-1.txt'),`methods=7\n${Array.from({length:7},(_,index)=>`${index*8} 148680`).join('\n')}\n`);
  assert.equal(readSentenceProducerReference(directory).length,1);
  for(const trace of [{calls:0,saved:0,failed:0},{calls:1,saved:0,failed:1},{calls:2,saved:2,failed:0}]){manifest(trace);assert.throws(()=>readSentenceProducerReference(directory));}
  manifest({calls:1,saved:1,failed:0});fs.writeFileSync(path.join(directory,'sentence-producer-2.txt'),sample);assert.throws(()=>readSentenceProducerReference(directory));
 }finally{fs.rmSync(directory,{recursive:true,force:true});}
});
test('DOM来源链拒绝文本长度漂移、未知属性值、坏序号及不存在的后节点',()=>{
 const raw='version=1\nnode 0 7 0 0 -\nnode 1 0 1 0 7532\nafter=1 complete=2\n';assert.equal(parseSentenceProducerNodes(raw).nodes[1].text,'甲');
 for(const text of [raw.slice(0,-1),raw.replace('node 1','node 2'),raw.replace('0 1 0 7532','0 2 0 7532'),raw.replace('7 0 0 -','7 0 1 -'),raw.replace('after=1','after=2'),raw.replace('complete=2','complete=3')])assert.throws(()=>parseSentenceProducerNodes(text));
});
