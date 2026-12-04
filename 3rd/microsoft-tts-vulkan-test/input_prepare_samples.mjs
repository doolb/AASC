/** 生成与模型无关的人工UTF16输入，供隔离原函数逐项对照。 */
import fs from 'node:fs';
import path from 'node:path';
try {
  if(!process.argv[2])throw new Error('请提供隔离参考目录');
  const directory=path.resolve(process.argv[2]),cases=new Set();
  const edges=[0x4dff,0x4e00,0x4e01,0x9fa5,0x9fa6,0x0061,0xd800,0xdc00];
  const spaces=[0x0009,0x000a,0x0020,0x00a0,0x1680,0x2000,0x2002,0x200a,0x2028,0x202f,0x3000];
  for(const left of edges)for(const right of edges)for(const space of spaces)for(const count of [1,2,3]) {
    cases.add(String.fromCharCode(left)+String.fromCharCode(space).repeat(count)+String.fromCharCode(right));
  }
  const chars=[...edges,...spaces,0xff0c,0xff11,0xff21,0xff41,0x3002,0x002c,0x002a,0x0031];
  let seed=0xa42f3c15;const random=(limit)=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed%limit;};
  for(let i=0;i<4000;i++){let text='';for(let n=1+random(16);n>0;n--)text+=String.fromCharCode(chars[random(chars.length)]);cases.add(text);}
  for(const length of [1,2,3,499,500,501])cases.add('甲'.repeat(length));
  const hex=(text)=>Array.from({length:text.length},(_,index)=>text.charCodeAt(index).toString(16).padStart(4,'0')).join('');
  const values=[...cases];if(values.length>20000 || values.some((value)=>!value || value.length>501 || value.includes('\0')))throw new Error('人工输入样本超出范围');
  fs.writeFileSync(path.join(directory,'input-prepare-input.txt'),values.map(hex).join('\n')+'\n');
  console.log(`前置处理人工输入：${values.length} 组`);
}catch(error){console.error(error.message);process.exitCode=1;}
