/** 原0d7d40的plain worker生产器研究；只接已确认0/6/7节点，不读取参考或DLL。 */
import {createNativeSentenceScanner} from './native_sentence_scanner.mjs';
import {isNativeSentenceSpace} from './native_sentence_space.mjs';
const invalid=()=>new Error('原请求生产器输入或DOM分支尚未覆盖');
const newline=code=>code===10||code===11||code===13||code===0x8d;
export function createNativeSentenceProducer(input,options){
 if(!Array.isArray(input)||input.length>1024)throw invalid();
 const nodes=Object.freeze(input.map(node=>{
  if(!node||![0,6,7].includes(node.kind)||node.attribute!==0||!Number.isInteger(node.length)||node.length<0||node.length>65536)throw invalid();
  if(node.kind===0){if(typeof node.text!=='string'||node.text.length!==node.length||node.text.includes('\0'))throw invalid();}
  else if(node.length!==0||node.text!==null)throw invalid();
  return Object.freeze({...node});
 }));
 const total=nodes.reduce((sum,node)=>sum+node.length,0);if(total>65536)throw invalid();
 const starts=[];let position=0;for(const node of nodes){starts.push(position);position+=node.length;}
 const scanner=createNativeSentenceScanner(options);let index=nodes.length?0:-1,offset=0,breakFlag=1;
 const sourcePosition=()=>index<0?total:starts[index]+offset;
 const advanceNode=()=>{index=index+1<nodes.length?index+1:-1;offset=0;};
 const state=()=>Object.freeze({index,offset,breakFlag});
 return Object.freeze({nodes,state,next(){
  if(index<0)return Object.freeze({status:1,text:'',start:total,end:total,after:state()});
  // 原仅在当前入口节点跳过换行；前置控制节点之后的文本仍保留初始换行。
  if(nodes[index].kind===0){const text=nodes[index].text;while(offset<text.length&&newline(text.charCodeAt(offset))&&isNativeSentenceSpace(text.charCodeAt(offset)))offset++;}
  const start=sourcePosition();let consumed=0,cut=false;
  for(let steps=0;steps<4096;steps++){
   if(index<0||cut){
    const current=nodes[index];breakFlag=Number(!current||current.kind===7||current.kind===0&&offset<current.length&&newline(current.text.charCodeAt(offset)));
    const end=sourcePosition();let text='';
    for(let at=0;at<nodes.length;at++)if(nodes[at].kind===0){const from=Math.max(0,start-starts[at]),to=Math.min(nodes[at].length,end-starts[at]);if(to>from)text+=nodes[at].text.slice(from,to);}
    return Object.freeze({status:0,text,start,end,after:state()});
   }
   const node=nodes[index];
   if(node.kind===0&&offset<node.length){
    const before=offset,remaining=node.length-offset,scan=scanner.scan(node.text.slice(offset));
    if(scan.status!==1||scan.length<1||scan.length>remaining)throw invalid();
    offset+=scan.length;let added=scan.length;
    if(scan.flag){
     while(offset<node.length&&consumed+added<500&&!newline(node.text.charCodeAt(offset))&&isNativeSentenceSpace(node.text.charCodeAt(offset))){offset++;added++;}
    }
    consumed+=added;cut=!!scan.flag||remaining>=500;
    if(consumed>500){cut=true;consumed-=added;offset=before;}
   }
   const ended=node.kind!==0||offset>=node.length;
   if(!cut&&ended&&consumed>0&&index+1<nodes.length&&[6,7].includes(nodes[index+1].kind))cut=true;
   if(cut){
    if(ended){if(index+1>=nodes.length)advanceNode();else if([6,7].includes(nodes[index+1].kind))advanceNode();}
    continue;
   }
   if(ended){advanceNode();continue;}
   // 正常scanner若未吃完整节点却未报边界，原函数会在同节点继续。
  }
  throw invalid();
 }});
}
/** 当前worker模板经实际XML层后的plain DOM；CR逐字符变空格，保留LF及实体原字符。 */
export function createNativePlainSentenceProducer(text,options){
 if(typeof text!=='string'||text.length>65536||text.includes('\0'))throw invalid();
 text=text.replace(/\r/gu,' ');
 return createNativeSentenceProducer([{kind:7,length:0,attribute:0,text:null},{kind:6,length:0,attribute:0,text:null},{kind:0,length:text.length,attribute:0,text}],options);
}
