/** 原句子词元函数的受限表情、末尾标点和EOF分支。 */
import {matchNativeSentenceEmoticon,isNativeSentenceEmoticonText} from './native_sentence_emoticon.mjs';
import {matchNativeSentenceSpecial} from './native_sentence_special.mjs';
const question=[0x21,0x3f,0x1c3,0x37e,0x55c,0x55e,0x61f,0x203c,0x2762,0xfe56,0xfe57];
const terminal=[0x589,0x964,0x3002,0xff01,0xff1f,0xff61];
const newline=[0x0a,0x0b,0x0d,0x8d];
export const nativeSentenceSpecialCodeUnits=Object.freeze([...question,...terminal,0x2026,...newline]);
const types=new Map([...question.map((code)=>[code,12]),...terminal.map((code)=>[code,19]),[0x2026,8],...newline.map((code)=>[code,16])]);
export function projectNativeSentenceToken(text,index,{mode=0,special=null}={}){
  if(typeof text!=='string'||text.length>499||text.includes('\0')||!Number.isInteger(index)||index<0||index>text.length||mode!==0)throw new Error('原句子词元入口无效或未覆盖');
  if(index===text.length)return Object.freeze({status:0,type:17,start:index,length:0,attribute:0,flags:0,end:index});
  if(isNativeSentenceEmoticonText(text)){
    const matched=matchNativeSentenceEmoticon(text,index);
    if(matched)return Object.freeze({status:0,type:18,start:index,length:matched,attribute:0,flags:0,end:index+matched});
  }
  // 原空白词元合并相邻空格和制表符，换行单独处理。
  if(special&&/^[A-Za-z0-9\u4e00-\u9fa5 \t\n]+$/u.test(text)&&(text[index]===' '||text[index]==='\t')){
    matchNativeSentenceSpecial('A',special);
    if(!special.entries.some((entry)=>entry[0]===text[index])){
      let end=index+1;while(end<text.length&&(text[end]===' '||text[end]==='\t'))end++;
      return Object.freeze({status:0,type:1,start:index,length:end-index,attribute:0,flags:0,end});
    }
  }
  // 已覆盖的中文终止标点后，原扫描器会预读完整的普通后词。
  if(index>0&&special&&(text[index-1]==='。'||text[index-1]==='！')){
    const context=/^[\u4e00-\u9fa5][A-Za-z0-9\u4e00-\u9fa5]*[。！]([A-Za-z0-9\u4e00-\u9fa5]+)([。！]?)$/u.exec(text);
    const word=context?.[1],tail=context?.[2];
    if(word&&index===text.length-word.length-tail.length){
      matchNativeSentenceSpecial('A',special);
      if(!special.entries.some((entry)=>text.slice(index).startsWith(entry)||entry.startsWith(word))){
        const attribute=(/[A-Za-z\u4e00-\u9fa5]/u.test(word)?1:0)|(/[0-9]/u.test(word)?2:0);
        return Object.freeze({status:0,type:3,start:index,length:word.length,attribute,flags:0,end:index+word.length});
      }
    }
  }
  // 受限中文后词必须紧接已核对空白，且整个上下文不含标点或其他 Unicode。
  if(index>0&&special&&/[ \t]/u.test(text[index-1])&&/^[A-Za-z0-9\u4e00-\u9fa5 \t]+$/u.test(text)){
    const suffix=text.slice(index),word=/^[\u4e00-\u9fa5][A-Za-z0-9\u4e00-\u9fa5]*(?=$|[ \t])/u.exec(suffix)?.[0];
    if(word){
      matchNativeSentenceSpecial('A',special);
      if(!special.entries.some((entry)=>suffix.startsWith(entry)||entry.startsWith(word))){
        const attribute=1|(/[0-9]/u.test(word)?2:0);
        return Object.freeze({status:0,type:3,start:index,length:word.length,attribute,flags:0,end:index+word.length});
      }
    }
  }
  // 空白后的词有前文，仍须用原语言词表排除特殊词。
  if(index>0&&special&&/[ \t\n]/u.test(text[index-1])&&/^[A-Za-z0-9 \t\n]+$/u.test(text)){
    const suffix=text.slice(index),word=/^[A-Za-z0-9]+(?=$|[ \t\n])/u.exec(suffix)?.[0];
    if(word&&matchNativeSentenceSpecial(suffix,special)===0&&matchNativeSentenceSpecial(word,special)===0){
      const attribute=(/[A-Za-z]/u.test(word)?1:0)|(/[0-9]/u.test(word)?2:0);
      return Object.freeze({status:0,type:3,start:index,length:word.length,attribute,flags:0,end:index+word.length});
    }
  }
  // 仅处理可验证的 ASCII 空白上下文；特殊词和其他标点保留未覆盖。
  if(index===0&&special&&/^[A-Za-z0-9 \t\n]+$/u.test(text)){
    const first=/^[A-Za-z0-9]+(?=[ \t\n])/u.exec(text)?.[0];
    if(first&&matchNativeSentenceSpecial(text,special)===0&&matchNativeSentenceSpecial(first,special)===0){
      const attribute=(/[A-Za-z]/u.test(first)?1:0)|(/[0-9]/u.test(first)?2:0);
      return Object.freeze({status:0,type:3,start:0,length:first.length,attribute,flags:0,end:first.length});
    }
  }
  // 长串必须提供原语言词表，且整段不能命中特殊词分支。
  if(index===0&&/^[A-Za-z0-9]+$/u.test(text)&&
     (text.length<=2||special&&matchNativeSentenceSpecial(text,special)===0)){
    const attribute=(/[A-Za-z]/u.test(text)?1:0)|(/[0-9]/u.test(text)?2:0);
    return Object.freeze({status:0,type:3,start:0,length:text.length,attribute,flags:0,end:text.length});
  }
  // 两句均有终止标点时，首词仍只读取第一个边界之前的普通词。
  if(index===0&&special){
    const word=/^([\u4e00-\u9fa5][A-Za-z0-9\u4e00-\u9fa5]*)[。！][A-Za-z0-9\u4e00-\u9fa5]+[。！]$/u.exec(text)?.[1];
    if(word){
      matchNativeSentenceSpecial('A',special);
      if(!special.entries.some((entry)=>text.startsWith(entry)||entry.startsWith(word))){
        const attribute=1|(/[0-9]/u.test(word)?2:0);
        return Object.freeze({status:0,type:3,start:0,length:word.length,attribute,flags:0,end:word.length});
      }
    }
  }
  // 句中边界只覆盖已核对的标点与后续字母数字/汉字，不包含英文句点。
  if(index===0&&special){
    const word=/^([\u4e00-\u9fa5][A-Za-z0-9\u4e00-\u9fa5]*)[。！， \n!][A-Za-z0-9\u4e00-\u9fa5]+$/u.exec(text)?.[1];
    if(word){
      matchNativeSentenceSpecial('A',special);
      if(!special.entries.some((entry)=>text.startsWith(entry)||entry.startsWith(word))){
        const attribute=1|(/[0-9]/u.test(word)?2:0);
        return Object.freeze({status:0,type:3,start:0,length:word.length,attribute,flags:0,end:word.length});
      }
    }
  }
  // 仅支持整个输入以一个已核对的标点或空白结尾，且特殊词无前缀冲突。
  if(index===0&&special){
    const word=/^([\u4e00-\u9fa5][A-Za-z0-9\u4e00-\u9fa5]*)(?:[。！？ ，\n.,!])$/u.exec(text)?.[1];
    if(word){
      matchNativeSentenceSpecial('A',special);
      if(!special.entries.some((entry)=>text.startsWith(entry)||entry.startsWith(word))){
        const attribute=1|(/[0-9]/u.test(word)?2:0);
        return Object.freeze({status:0,type:3,start:0,length:word.length,attribute,flags:0,end:word.length});
      }
    }
  }
  // 汉字连续词只接受已逐字核对的区间与组合，并保守排除任何特殊词前缀。
  if(index===0&&special&&/^[A-Za-z0-9\u4e00-\u9fa5]+$/u.test(text)&&/[\u4e00-\u9fa5]/u.test(text)&&
     (text.charCodeAt(0)>=0x4e00||text.length===2)){
    matchNativeSentenceSpecial('A',special); // 同时校验两组词表的格式和排序。
    if(!special.entries.some((entry)=>text.startsWith(entry))){
      const attribute=1|(/[0-9]/u.test(text)?2:0);
      return Object.freeze({status:0,type:3,start:0,length:text.length,attribute,flags:0,end:text.length});
    }
  }
  const code=text.charCodeAt(index);
  // 原分支排除字母数字、空白和引号；表情预识别具有更高优先级。
  if(special&&isNativeSentenceEmoticonText(text)&&text.length-index>1&&/^[!#$%&()*+,\-./:;<=>?@[\\\]^_`{|}~][\x01-\x7f]*$/u.test(text.slice(index))){
    const matched=matchNativeSentenceSpecial(text.slice(index),special);
    if(matched)return Object.freeze({status:0,type:3,start:index,length:matched,attribute:0x41,flags:0,end:index+matched});
  }
  // 原句中中文终止标点直接输出，但要排除未知特殊词入口。
  if(special&&text.length-index>1&&(code===0x3002||code===0xff01||code===0xff1f)&&isNativeSentenceEmoticonText(text)){
    matchNativeSentenceSpecial('A',special);
    if(!special.entries.some((entry)=>entry.charCodeAt(0)===code))return Object.freeze({status:0,type:19,start:index,length:1,attribute:0,flags:0,end:index+1});
  }
  if(text.length===1&&index===0&&code>=0x4e00&&code<=0x9fa5)return Object.freeze({status:0,type:3,start:0,length:1,attribute:1,flags:0,end:1});
  const type=text.length-index===1?types.get(code):undefined;
  if(type===undefined)throw Object.assign(new Error('原句子词元分支未覆盖'),{code:'NATIVE_SENTENCE_TOKEN_UNCOVERED'});
  return Object.freeze({status:0,type,start:index,length:1,attribute:0,flags:0,end:index+1});
}
