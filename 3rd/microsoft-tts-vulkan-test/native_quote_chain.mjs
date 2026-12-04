/** 原引号范围阶段；范围和音节计数由入口提供。 */
import { previousPronounceableWord } from './native_previous_pronounceable.mjs';
export function applyNativeQuoteChain(words,groups,configLength){
  if(!Array.isArray(words)||!words.length||words.length>1024||!Array.isArray(groups)||groups.length>1024||
      !Number.isInteger(configLength)||configLength<0||configLength>0xffffffff)throw new Error('原引号阶段输入无效');
  const result=words.map((word)=>{
    if(!word||!Number.isInteger(word.kind)||![0,1].includes(word.pronNonempty)||!Number.isInteger(word.syllables)||word.syllables<0||word.syllables>4096||
      !Number.isInteger(word.state)||!Number.isInteger(word.level)||!Number.isInteger(word.marker)||!Number.isInteger(word.stateLocked)||!Number.isInteger(word.guardB)||word.guardB!==word.stateLocked)throw new Error('原引号词字段无效');
    return {...word};
  });
  const lexical=()=>result.map((item)=>({kind:item.kind,text:item.pronNonempty?'x':null}));
  let last=-1;for(let i=result.length-1;i>=0;i--)if((result[i].kind===0||result[i].kind===4)&&result[i].pronNonempty){last=i;break;}
  const markPrevious=(position,isEnd)=>{
    const index=previousPronounceableWord(lexical(),position);
    if(index<0 || (isEnd&&index===last))return;
    const word=result[index];
    if(word.state>=3||word.guardB!==0)return;
    if(word.stateLocked===0)word.state=3;
    word.level=configLength===10000?1:2;word.stateLocked=1;word.guardB=1;
  };
  for(const group of groups){
    if(!group||!Number.isInteger(group.start)||!Number.isInteger(group.end)||group.start<0||group.end<=group.start||group.end>=result.length)throw new Error('原引号范围无效');
    const eligible=result.slice(group.start,group.end).filter((word)=>(word.kind===0||word.kind===4)&&word.pronNonempty);
    if(eligible.length<=1||eligible.reduce((total,word)=>total+word.syllables,0)<=3)continue;
    result[group.start].marker=10;markPrevious(group.start,false);
    result[group.end].marker=11;markPrevious(group.end,true);
  }
  return result;
}
