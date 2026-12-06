/** 原1b6650在额外词表为空时的缩写分支；真实Unicode元音查询由调用方提供。 */
import {nativeSentenceCharacter as classify} from './native_sentence_character.mjs';
const invalid=()=>new Error('原缩写识别输入或配置尚未覆盖');
const dot=code=>code===0x2e||code===0xff0e||code===0x6d4;
const no=Object.freeze({matched:false,caps:false});
// 原482770元音位和482670归一化后的y；仅在Latin1范围使用，避免推广宿主Unicode。
const latinVowel=code=>code===0x9f||code===0xd8||code===0xf8||/^[aeiouy]$/u.test(String.fromCharCode(code).normalize('NFD').replace(/\p{M}/gu,'').toLowerCase());
export function createNativeSentenceAbbreviation(options){
 if(!options||options.otherListsAbsent!==true||options.language!==2052||!Object.hasOwn(options,'unicodeVowel')||options.unicodeVowel!==null&&typeof options.unicodeVowel!=='function')throw invalid();
 const query=options.unicodeVowel;
 return Object.freeze({prepare(text){
  if(typeof text!=='string'||text.length>500||text.includes('\0'))throw invalid();
  let first=0;
  const skipDigits=()=>{while(first<text.length){const bits=classify(text.charCodeAt(first));if(bits&16||!(bits&20))break;first++;}};
  skipDigits();
  if(first+1<text.length&&(text[first]===','||text[first]==='.')){first++;skipDigits();}
  const word=text.slice(first),length=word.length;
  if(first!==0&&length<=2||length>=128)return no;
  if(length>=3&&(classify(word.charCodeAt(0))&1)){
   let vowel=false,lower=false;
   for(let index=0;index<length;index++){
    const code=word.charCodeAt(index);
    if(!vowel){
     if(code<256)vowel=latinVowel(code);
     else if(query){const value=query(code);if(typeof value!=='boolean')throw invalid();vowel=value;}
    }
    if(classify(code)&2)lower=true;
   }
   // 原1b6a72跳到1b6d18明确返回1；这类无元音的大小写组合也是缩写。
   if(!vowel&&lower)return Object.freeze({matched:true,caps:false});
  }
  if(length<=3||length%2)return no;
  let caps=true;
  for(let index=0;index<length;index++){
   const code=word.charCodeAt(index),bits=classify(code);
   if(index%2){if(!dot(code))return no;continue;}
   if(!(bits&16))return no;if(!(bits&1))caps=false;
  }
  return Object.freeze({matched:true,caps});
 }});
}
