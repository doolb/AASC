/** 只接受与完整编码器结束清单一一对应的隔离调用点。 */
import fs from 'node:fs';import path from 'node:path';import {readReferenceCapture} from './reference_compare.mjs';
const invalid=()=>new Error('编码器调用点参考无效或不完整');
export function parseEncoderCallsite(raw){
  if(typeof raw!=='string'||raw.length>512)throw invalid();
  const match=/^module=([a-zA-Z0-9_.-]{1,127}) relative=([0-9a-f]{1,16})\r?\nstack=(unavailable|(?:[0-9a-f]{1,8}(?:,[0-9a-f]{1,8})*)?)\r?\n$/u.exec(raw);if(!match)throw invalid();
  const relative=Number.parseInt(match[2],16);if(!Number.isSafeInteger(relative)||relative<0||relative>=0x10000000||match[1]==='unknown'&&relative!==0)throw invalid();
  const stack=match[3]==='unavailable'?null:match[3]?match[3].split(',').map((value)=>Number.parseInt(value,16)):[];
  if(stack&&(stack.length>32||stack.some((value)=>value>=0x5b0000)))throw invalid();
  return {module:match[1],relative,stack};
}
export function readEncoderCallsites(directory){
  const capture=readReferenceCapture(directory,{requireComplete:true}),manifest=JSON.parse(fs.readFileSync(path.join(directory,'capture-complete.json'),'utf8')),item=manifest.sessions[0];
  if(item.runs!==capture.chunks.length)throw invalid();
  return Array.from({length:item.runs},(_,index)=>{
    const file=`encoder-caller-s${String(item.session).padStart(3,'0')}-r${String(index+1).padStart(3,'0')}.txt`;
    return parseEncoderCallsite(fs.readFileSync(path.join(directory,file),'utf8'));
  });
}
