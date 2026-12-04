import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {readPostOriginReference} from '../post_origin_reference.mjs';
import {loadNativePostPipeline} from '../native_post_pipeline.mjs';

test('原初始词追踪校验词数、格式、尾部和专用计数',()=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'tts-post-origin-test-'));
  try{
    const manifest=path.join(directory,'capture-complete.json'),file=path.join(directory,'post-origin-1.txt');
    const write=(trace)=>fs.writeFileSync(manifest,JSON.stringify({postOriginTrace:trace}));
    const content='source=7532 count=1\ntype=0 text=7532 category= tag=65535\n';
    write({calls:1,saved:1,failed:0});fs.writeFileSync(file,content);
    assert.deepEqual(readPostOriginReference(directory),[{source:'甲',words:[{type:0,text:'甲',category:'',tag:65535}]}]);
    for(const bad of [content.trimEnd(),content.replace('count=1','count=2'),content.replace('type=0','type=2'),content.replace('tag=65535','tag=65536')]){
      fs.writeFileSync(file,bad);assert.throws(()=>readPostOriginReference(directory),/无效/u);
    }
    fs.writeFileSync(file,content);write({calls:1,saved:0,failed:1});assert.throws(()=>readPostOriginReference(directory),/无效/u);
  }finally{fs.rmSync(directory,{recursive:true,force:true});}
});

test('组合入口必须明确确认其他原识别器处于未命中范围',()=>{
  assert.throws(()=>loadNativePostPipeline('/unused'),/未覆盖/u);
});
