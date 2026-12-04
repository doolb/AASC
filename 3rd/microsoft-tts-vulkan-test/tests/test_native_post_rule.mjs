import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { findNativePostRule } from '../native_post_rule.mjs';
import { readPostRuleReference } from '../post_rule_reference.mjs';
const word=(text,start,extra={})=>({text,start,sourceLength:text.length,kind:0,tag:65535,hasAttribute:false,...extra});

test('候选选择先采用可用字面规则并校验原词对象', () => {
  const model={ longest:()=>({ index:3,pattern:'甲,乙',wordBoundary:true }), keyAt:()=>{throw new Error('不应查询模板');} };
  const matcher={ match:()=>{throw new Error('不应查询模板');} };
  assert.deepEqual(findNativePostRule(model,matcher,[word('甲',0),word('乙',1)],85),{index:3,pattern:'甲,乙',captures:[]});
  assert.throws(()=>findNativePostRule(model,matcher,[word('',0)],85),/无效/u);
});

test('模板捕获遵守逗号约束并拒绝不连续词', () => {
  let pattern='前*';
  const model={ longest:()=>null,keyAt:()=>pattern };
  const matcher={ match:()=>({ index:7,consumed:4,captures:[{start:1,end:4}] }) };
  const words=[word('前甲',100),word('乙',102)];
  assert.deepEqual(findNativePostRule(model,matcher,words,85),{index:7,pattern:'前*',captures:['甲']});
  pattern='*乙';
  assert.equal(findNativePostRule(model,matcher,words,85),null);
  pattern='前*,乙';
  assert.equal(findNativePostRule(model,matcher,[words[0],word('乙',103)],85),null);
});

test('原候选参考拒绝输入输出数量、状态与顺序损坏', () => {
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'tts-post-rule-test-'));
  try {
    const manifest=path.join(directory,'capture-complete.json'),input=path.join(directory,'post-rule-input.txt'),output=path.join(directory,'post-rule-reference.txt');
    fs.writeFileSync(manifest,JSON.stringify({postRuleTrace:{calls:1,saved:1,failed:0}}));
    fs.writeFileSync(input,'7532\t4e59\t0\n');
    const valid='case=0 status=0 index=3 pattern=7532002c4e59 cap= cap= cap= cap= cap=\n';
    fs.writeFileSync(output,valid);
    assert.deepEqual(readPostRuleReference(directory),[{first:'甲',second:'乙',mode:0,result:{index:3,pattern:'甲,乙',captures:[]}}]);
    for (const bad of [valid.trimEnd(),valid.replace('case=0','case=1'),valid.replace('status=0','status=2'),valid.replace('index=3','index=-1')]) {
      fs.writeFileSync(output,bad); assert.throws(()=>readPostRuleReference(directory),/无效/u);
    }
    fs.writeFileSync(output,valid);fs.writeFileSync(manifest,JSON.stringify({postRuleTrace:{calls:1,saved:0,failed:1}}));
    assert.throws(()=>readPostRuleReference(directory),/无效/u);
  } finally {fs.rmSync(directory,{recursive:true,force:true});}
});
