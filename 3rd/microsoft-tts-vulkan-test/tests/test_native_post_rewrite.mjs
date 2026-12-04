import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {rewriteNativePostWords} from '../native_post_rewrite.mjs';
import {readPostRewriteReference} from '../post_rewrite_reference.mjs';
const word=(text,start)=>({text,kind:0,tag:65535,start,sourceLength:text.length,hasAttribute:false});

test('替换多词后继续扫描，并按 UTF16 长度更新来源位置',()=>{
  const model={
    longest:(key)=>key.startsWith('甲,乙')?{index:0,pattern:'甲,乙',wordBoundary:true}:
      key.startsWith('词,丙')?{index:1,pattern:'词,丙',wordBoundary:true}:null,
    keyAt:()=>'',replacementAt:(index)=>['新,词','终'][index]
  },matcher={match:()=>null},input=[word('甲',100),word('乙',101),word('丙',102)];
  const result=rewriteNativePostWords(model,matcher,input,85);
  assert.deepEqual(result,{words:[word('新',100),word('终',101)],replacements:2});
  assert.deepEqual(input,[word('甲',100),word('乙',101),word('丙',102)]);
  assert.throws(()=>rewriteNativePostWords(model,matcher,input,85,{maximumSteps:1}),/无效/u);
  assert.throws(()=>rewriteNativePostWords(model,matcher,[{...input[0],unknown:true}],85),/未覆盖/u);
});

test('模板替换展开捕获并拒绝缺失捕获',()=>{
  const matcher={match:(key)=>key.startsWith('前甲')?{index:1,consumed:4,captures:[{start:1,end:4}]}:null};
  const model={longest:()=>null,keyAt:()=> '前*',replacementAt:()=> '捕/1,尾'};
  assert.deepEqual(rewriteNativePostWords(model,matcher,[word('前甲',100),word('乙',102)],85),{
    words:[word('捕甲',100),word('尾',102),word('乙',102)],replacements:1
  });
  const exact={longest:(key)=>key.startsWith('甲')?{index:0,pattern:'甲',wordBoundary:true}:null,keyAt:()=>'',replacementAt:()=>'/1'};
  assert.throws(()=>rewriteNativePostWords(exact,{match:()=>null},[word('甲',0)],85),/未覆盖/u);
});

test('词链前后追踪拒绝截断、计数和合成样本不一致',()=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'tts-post-rewrite-test-'));
  try{
    const manifest=path.join(directory,'capture-complete.json'),before=path.join(directory,'post-rewrite-before-1.txt'),after=path.join(directory,'post-rewrite-after-1.txt');
    fs.writeFileSync(manifest,JSON.stringify({postRewriteTrace:{calls:1,saved:1,failed:0}}));
    const line='count=1\nkind=0 tag=65535 start=0 length=1 attr=0 text=7532\n';
    fs.writeFileSync(before,line);fs.writeFileSync(after,line);
    assert.deepEqual(readPostRewriteReference(directory),[{before:[word('甲',0)],after:[word('甲',0)]}]);
    fs.writeFileSync(after,line.trimEnd());assert.throws(()=>readPostRewriteReference(directory),/无效/u);
    fs.writeFileSync(after,line.replace('count=1','count=2'));assert.throws(()=>readPostRewriteReference(directory),/无效/u);
    fs.writeFileSync(after,line);fs.writeFileSync(path.join(directory,'post-rewrite-input.txt'),'7532\t4e59\n');
    assert.throws(()=>readPostRewriteReference(directory),/无效/u);
  }finally{fs.rmSync(directory,{recursive:true,force:true});}
});
