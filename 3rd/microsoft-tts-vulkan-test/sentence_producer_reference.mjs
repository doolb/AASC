/** 原请求生产器真实调用的完整参考，只含模式和相对DOM游标。 */
import fs from 'node:fs';import path from 'node:path';
const invalid=()=>new Error('原请求生产器参考无效或不完整');
export function parseSentenceProducerInterface(raw,oldInterface){
 if(typeof raw!=='string'||raw.length>1024||!raw.endsWith('\n')||![0,1].includes(oldInterface))throw invalid();
 const lines=raw.replace(/\r\n/gu,'\n').slice(0,-1).split('\n'),count=oldInterface?7:0;
 if(lines.length!==count+1||lines[0]!==`methods=${count}`)throw invalid();
 return Object.freeze(lines.slice(1).map((line,index)=>{
  const match=/^(\d+) ([a-f0-9]{1,6})$/u.exec(line);if(!match||Number(match[1])!==index*8||parseInt(match[2],16)>=0x5b0000)throw invalid();return parseInt(match[2],16);
 }));
}
export function parseSentenceProducerNodes(raw){
 if(typeof raw!=='string'||raw.length>1024*1024||!raw.endsWith('\n'))throw invalid();
 const lines=raw.replace(/\r\n/gu,'\n').slice(0,-1).split('\n'),tail=/^after=(-?\d+) complete=(\d+)$/u.exec(lines.at(-1));
 if(lines[0]!=='version=1'||!tail||lines.length>1026||Number(tail[2])!==lines.length-2)throw invalid();
 const nodes=lines.slice(1,-1).map((line,index)=>{
  const match=/^node (\d+) (\d+) (\d+) ([0-3]) (-|[0-9a-f]+)$/u.exec(line);if(!match||Number(match[1])!==index)throw invalid();
  const kind=Number(match[2]),length=Number(match[3]),attribute=Number(match[4]),hex=match[5],textual=[0,4,9].includes(kind);
  if(kind>64||length>65536||!textual&&(attribute!==0||hex!=='-')||textual&&(length?hex.length!==length*4||hex==='-':hex!=='-'))throw invalid();
  let text=null;if(textual){text='';if(length)for(let at=0;at<hex.length;at+=4){const code=parseInt(hex.slice(at,at+4),16);if(!code)throw invalid();text+=String.fromCharCode(code);}}
  return Object.freeze({kind,length,attribute,text});
 });
 const after=Number(tail[1]);if(after< -1||after>=nodes.length||nodes.reduce((sum,node)=>sum+node.length,0)>65536)throw invalid();
 return Object.freeze({nodes:Object.freeze(nodes),afterIndex:after});
}
export function parseSentenceProducerReference(raw,call){
 if(typeof raw!=='string'||raw.length>1024||!raw.endsWith('\n')||!Number.isSafeInteger(call)||call<1)throw invalid();
 const lines=raw.replace(/\r\n/gu,'\n').slice(0,-1).split('\n'),head=/^call=(\d+) status=(-?\d+) output=([01]) afterSame=([01])$/u.exec(lines[0]);
 if(lines.length!==4||!head||Number(head[1])!==call||lines[3]!=='complete=1')throw invalid();
 const status=Number(head[2]);if(!Number.isSafeInteger(status)||status< -2147483648||status>2147483647)throw invalid();
 const phases=[0,1].map(phase=>{
  const match=/^([01]) ([01]) ([01]) (\d+) (\d+) (\d+) ([01])$/u.exec(lines[phase+1]);if(!match||Number(match[1])!==phase)throw invalid();
  const [,oldInterface,alternate,kind,length,offset,breakFlag]=match.slice(1).map(Number);
  if(kind!==0xffffffff&&kind>64||length>65536||offset>length||kind===0xffffffff&&(length!==0||offset!==0))throw invalid();
  return Object.freeze({oldInterface,alternate,kind,length,offset,breakFlag});
 });
 return Object.freeze({call,status,output:head[3]==='1',afterSame:head[4]==='1',before:phases[0],after:phases[1]});
}
export function readSentenceProducerReference(directory){
 const trace=JSON.parse(fs.readFileSync(path.join(directory,'capture-complete.json'),'utf8')).sentenceProducerTrace;
 if(!trace||!Number.isSafeInteger(trace.calls)||trace.calls<1||trace.calls>4096||trace.saved!==trace.calls||trace.failed!==0)throw invalid();
 const files=fs.readdirSync(directory).filter(name=>/^sentence-producer-\d+\.txt$/u.test(name));if(files.length!==trace.calls)throw invalid();
 if(fs.readdirSync(directory).filter(name=>/^sentence-producer-nodes-\d+\.txt$/u.test(name)).length!==trace.calls)throw invalid();
 if(fs.readdirSync(directory).filter(name=>/^sentence-producer-interface-\d+\.txt$/u.test(name)).length!==trace.calls)throw invalid();
 return Object.freeze(Array.from({length:trace.calls},(_,index)=>{
  const name=`sentence-producer-${index+1}.txt`;if(!files.includes(name))throw invalid();const file=path.join(directory,name),stat=fs.statSync(file);
  if(!stat.isFile()||stat.size>1024)throw invalid();const result=parseSentenceProducerReference(fs.readFileSync(file,'utf8'),index+1);
  const nodeFile=path.join(directory,`sentence-producer-nodes-${index+1}.txt`),nodeStat=fs.statSync(nodeFile);if(!nodeStat.isFile()||nodeStat.size>1024*1024)throw invalid();
  const chain=parseSentenceProducerNodes(fs.readFileSync(nodeFile,'utf8')),first=chain.nodes[0],after=chain.nodes[chain.afterIndex];
  if((first?.kind??0xffffffff)!==result.before.kind||(first?.length??0)!==result.before.length||(after?.kind??0xffffffff)!==result.after.kind||(after?.length??0)!==result.after.length||result.afterSame!==(chain.nodes.length?chain.afterIndex===0:chain.afterIndex===-1))throw invalid();
  const interfaceFile=path.join(directory,`sentence-producer-interface-${index+1}.txt`),interfaceStat=fs.statSync(interfaceFile);if(!interfaceStat.isFile()||interfaceStat.size>1024)throw invalid();
  const methods=parseSentenceProducerInterface(fs.readFileSync(interfaceFile,'utf8'),result.before.oldInterface);
  return Object.freeze({...result,...chain,methods});
 }));
}
