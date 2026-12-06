/** 严格离线比较原PCM及原Sonic段界；参考不作为正式合成输入。 */
import fs from 'node:fs';import path from 'node:path';import {fileURLToPath}from'node:url';import{spawnSync}from'node:child_process';
import{readReferenceCapture}from'./reference_compare.mjs';
const invalid=()=>new Error('原语速参考无效或不完整');
const project=path.dirname(fileURLToPath(import.meta.url));
function readSegments(directory,encoderRuns){
 const files=fs.readdirSync(directory).filter(name=>/^s\d+-r\d+-o00\.json$/u.test(name)).sort(),segments=[];let session=null,run=0,pending=0,opened=false;
 for(const name of files){
  const meta=JSON.parse(fs.readFileSync(path.join(directory,name),'utf8'));if(meta.name!=='wave')continue;
  const match=/^s(\d+)-r(\d+)-o00\.json$/u.exec(name),current=Number(match[1]),number=Number(match[2]);
  if(session!==null&&session!==current||number!==run+1||meta.type!==1||meta.shape?.length!==3||meta.shape[0]!==1||meta.shape[1]!==1||!Number.isInteger(meta.shape[2])||meta.shape[2]<1||meta.bytes!==meta.shape[2]*4)throw invalid();
  session=current;run=number;const prefix=name.replace(/-o00\.json$/u,''),controlMeta=JSON.parse(fs.readFileSync(path.join(directory,prefix+'-i03.json'),'utf8')),control=fs.readFileSync(path.join(directory,prefix+'-i03.bin'));
  if(controlMeta.name!=='streaming_control'||controlMeta.type!==7||JSON.stringify(controlMeta.shape)!=='[1]'||controlMeta.bytes!==8||control.length!==8||fs.statSync(path.join(directory,prefix+'-o00.bin')).size!==meta.bytes)throw invalid();
  const value=Number(control.readBigInt64LE());if(![0,1,2].includes(value)||value===0&&opened||value===1&&!opened)throw invalid();
  opened=true;pending+=meta.shape[2];if(value===2){segments.push(pending);pending=0;opened=false;}
 }
 if(opened||pending||segments.length!==encoderRuns)throw invalid();return segments;
}
try{
 if(!process.argv[2])throw new Error('请提供语速参考清单');const manifest=path.resolve(process.argv[2]),rows=JSON.parse(fs.readFileSync(manifest,'utf8'));if(!Array.isArray(rows)||!rows.length||rows.length>1000)throw invalid();
 const verified=rows.map(row=>{
  if(!row||row.status!==0||typeof row.reference!=='string'||typeof row.text!=='string'||!Number.isInteger(row.speed)||row.speed< -10||row.speed>10)throw invalid();
  const directory=path.resolve(path.dirname(manifest),row.reference),request=JSON.parse(fs.readFileSync(path.join(directory,'request.json'),'utf8')),capture=readReferenceCapture(directory,{requireComplete:true});
  if(request.text!==row.text||request.speed!==row.speed||request.voice!=='Microsoft Xiaoxiao')throw invalid();
  const speeds=fs.readdirSync(directory).filter(name=>/^s\d+-r\d+-i01\.json$/u.test(name)).sort().flatMap(name=>{const meta=JSON.parse(fs.readFileSync(path.join(directory,name),'utf8'));if(meta.name!=='speed_ratios')return[];const data=fs.readFileSync(path.join(directory,name.replace(/\.json$/u,'.bin')));if(meta.type!==1||meta.bytes!==data.length||data.length%4)throw invalid();return [{shape:meta.shape,bytes:data.toString('hex')}];});
  if(speeds.length!==capture.chunks.length)throw invalid();return {...row,directory,chunks:capture.chunks,speeds};
 });
 const requests=verified.map(row=>{const base=verified.filter(item=>item.text===row.text&&item.speed===0);if(base.length!==1||JSON.stringify(base[0].chunks)!==JSON.stringify(row.chunks)||JSON.stringify(base[0].speeds)!==JSON.stringify(row.speeds))throw invalid();return {base:path.join(base[0].directory,'reference.wav'),target:path.join(row.directory,'reference.wav'),segments:readSegments(base[0].directory,base[0].chunks.length),speed:row.speed};});
 const python=process.env.TTS_CPU_PYTHON||(fs.existsSync(path.join(project,'.venv/bin/python3'))?path.join(project,'.venv/bin/python3'):'python3');
 const result=spawnSync(python,[path.join(project,'compare_native_rate.py')],{input:JSON.stringify(requests),encoding:'utf8',timeout:60000,maxBuffer:1024*1024});if(result.status!==0)throw new Error('Sonic比较子进程失败');
 const comparisons=JSON.parse(result.stdout);if(!Array.isArray(comparisons)||comparisons.length!==rows.length||comparisons.some((row,index)=>row.index!==index||typeof row.matched!=='boolean'))throw invalid();
 const report={cases:comparisons.length,matched:comparisons.filter(row=>row.matched).length,comparisons,scope:'同一原PCM和实际段界的完整WAV比较；不代表独立声学数值等价或正式段界已恢复'};
 if(process.argv[3])fs.writeFileSync(path.resolve(process.argv[3]),JSON.stringify(report,null,2));console.log(JSON.stringify({cases:report.cases,matched:report.matched,segments:requests.reduce((sum,row)=>sum+row.segments.length,0)}));if(report.matched!==report.cases)process.exitCode=1;
}catch(error){console.error(error.message);process.exitCode=1;}
