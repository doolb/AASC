import {test} from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {parsePronMapReference,pronMapProbeCase,readPronMapReference} from '../pron_map_reference.mjs';
test('原音素映射参考严格验证事件数量、顺序、编码和结尾',()=>{
  const lines=['source 1 0001','cases=1025'];
  for(let i=0;i<1025;i++)lines.push(`case ${i} 2147500037 0 -`);
  lines.push('target 1 0002','end=1025');const data=lines.join('\n')+'\n',result=parsePronMapReference(data);
  assert.equal(result.cases.length,1025);assert.deepEqual(pronMapProbeCase(2,1),{codes:[1,1],capacity:1});
  for(const bad of [data.trimEnd(),data.replace('cases=1025','cases=1024'),data.replace('case 1 ','case 2 '),data.replace('source 1 0001','source 1 0000'),data.replace('end=1025','end=1024')])assert.throws(()=>parsePronMapReference(bad));
});

test('完整性清单必须确认探针一次成功且无失败',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'tts-pron-map-')),manifest=path.join(dir,'capture-complete.json'),file=path.join(dir,'pron-map-reference.txt');
  try{const lines=['source 1 0001','cases=1025'];for(let i=0;i<1025;i++)lines.push(`case ${i} 0 0 -`);lines.push('target 1 0002','end=1025');fs.writeFileSync(file,lines.join('\n')+'\n');
    const good={quoteChainTrace:{calls:1,saved:1,failed:0},pronMapTrace:{calls:1,saved:1,failed:0}};fs.writeFileSync(manifest,JSON.stringify(good));assert.equal(readPronMapReference(dir).cases.length,1025);
    for(const probe of [{calls:0,saved:0,failed:0},{calls:1,saved:0,failed:1},{calls:2,saved:2,failed:0}]){fs.writeFileSync(manifest,JSON.stringify({...good,pronMapTrace:probe}));assert.throws(()=>readPronMapReference(dir));}
  }finally{fs.unlinkSync(file);fs.unlinkSync(manifest);fs.rmdirSync(dir);}
});

test('跨语言探针验证扩展双码元样本和格式',()=>{
  const lines=['source 1 0001','cases=3336'];for(let i=0;i<3336;i++)lines.push(`case ${i} 0 0 -`);lines.push('target 1 0002','end=3336');
  const data=lines.join('\n')+'\n',parsed=parsePronMapReference(data);assert.equal(parsed.cross,true);assert.equal(parsed.cases.length,3336);
  assert.deepEqual(pronMapProbeCase(1025,1,{cross:true}),{codes:[1,1],capacity:385});
  assert.deepEqual(pronMapProbeCase(3328,1,{cross:true}),{codes:[48,48],capacity:385});
  assert.deepEqual(pronMapProbeCase(3335,1,{cross:true}),{codes:[1,255,1],capacity:2});
  assert.throws(()=>parsePronMapReference(data.replace('case 2000 ','case 2001 ')));
});
