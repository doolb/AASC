/** 原1b5eb4表情预识别的ASCII和受限常用汉字路径。 */
const invalid=()=>new Error('原句子表情识别输入无效或未覆盖');
const alpha=(code)=>code>=65&&code<=90||code>=97&&code<=122||code>=0x4e00&&code<=0x9fa5;
const digit=(code)=>code>=48&&code<=57;
const alnum=(code)=>alpha(code)||digit(code);
const mouthMask=0x10008210500081n;
export function matchNativeSentenceEmoticon(text,index=0){
  if(typeof text!=='string'||!text.length||text.length>499||/[^\x01-\x7f\u4e00-\u9fa5]/u.test(text)||!Number.isInteger(index)||index<0||index>=text.length)throw invalid();
  let remaining=text.length-index,current=text.charCodeAt(index),cursor=index+1;
  if(remaining<3||current!==0x3a){
    if(current===0x3e||current===0x7d){remaining--;if(!remaining)return 0;current=text.charCodeAt(cursor++);}
    if(remaining>2&&current===0x38&&text.charCodeAt(cursor)===0x2f&&digit(text.charCodeAt(cursor+1)))return 0;
    if(current!==0x3a&&current!==0x3b&&current!==0x38&&current!==0x25)return 0;
  }else{
    const next=text.charCodeAt(cursor),third=text.charCodeAt(cursor+1);
    if(next===0x2f&&third===0x2f)return 0;
    if(digit(next)&&digit(third))return 0;
    if(next===0x5c&&alnum(third))return 0;
  }
  let left=remaining-1;if(!left)return 0;
  let mouth=text.charCodeAt(cursor++);
  if(mouth===0x2d||mouth===0x5e){left=remaining-2;if(!left)return 0;mouth=text.charCodeAt(cursor++);}
  const masked=mouth>=0x28&&mouth<=0x5c&&((mouthMask>>BigInt(mouth-0x28))&1n)!==0n;
  if(!masked&&mouth!==0x6f&&mouth!==0x7c&&!((mouth===0x30||mouth===0x29)&&text.charCodeAt(cursor-2)!==0x38))return 0;
  let matched=cursor-index,lookahead=mouth;
  if((mouth===0x28||mouth===0x29)&&--left!==0){lookahead=text.charCodeAt(cursor++);if(lookahead===mouth)matched++;}
  if(alpha(lookahead)&&left!==1&&alnum(text.charCodeAt(cursor)))return 0;
  return matched;
}
