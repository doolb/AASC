/** 原0d5708/482770用于句子词元的字符位；公开旧版属性不依赖宿主Unicode版本。 */
import fs from 'node:fs';
const invalid=()=>new Error('原句子字符属性输入无效');
const data=JSON.parse(fs.readFileSync(new URL('./data/unicode-3-sentence-properties.json',import.meta.url),'utf8'));
if(data.version!=='3.0.0'||!Array.isArray(data.sources)||data.sources.length!==2)throw invalid();
const properties=Object.fromEntries(['upper','lower','alphabetic','digit','space'].map(name=>{
 const ranges=data[name];if(!Array.isArray(ranges)||!ranges.length||ranges.length>1024)throw invalid();let previous=-1;
 for(const pair of ranges){if(!Array.isArray(pair)||pair.length!==2||!pair.every(Number.isInteger)||pair[0]<=previous||pair[1]<pair[0]||pair[1]>65535)throw invalid();previous=pair[1];Object.freeze(pair);}
 return [name,Object.freeze(ranges)];
}));
const includes=(ranges,code)=>{let lower=0,upper=ranges.length-1;while(lower<=upper){const middle=(lower+upper)>>>1,[first,last]=ranges[middle];if(code<first)upper=middle-1;else if(code>last)lower=middle+1;else return true;}return false;};
/** 返回1大写/2小写/4数字/8空白/16字母，各位独立；低256按原短表。 */
export function nativeSentenceCharacter(code){
 if(!Number.isInteger(code)||code<0||code>65535)throw invalid();
 if(code<256){
  const upper=code>=65&&code<=90||code>=0xc0&&code<=0xd6||code>=0xd8&&code<=0xde;
  const lower=code>=97&&code<=122||code>=0xdf&&code<=0xf6||code>=0xf8;
  const digit=code>=48&&code<=57||code===0xb2||code===0xb3||code===0xb9||code>=0xbc&&code<=0xbe;
  const space=code>=9&&code<=13||code===32||code===0xa0;
  return Number(upper)|Number(lower)<<1|Number(digit)<<2|Number(space)<<3|Number(upper||lower)<<4;
 }
 const alpha=includes(properties.alphabetic,code)||code===0xe46||code>=0xe48&&code<=0xe4c||code===0xe4e;
 return Number(includes(properties.upper,code))|Number(includes(properties.lower,code))<<1|Number(includes(properties.digit,code))<<2|Number(includes(properties.space,code))<<3|Number(alpha)<<4;
}
/** 原1b5bc4固定符号；顺序与后续词元类型判定分开。 */
const symbols=new Set([0x23,0x25,0x26,0x2a,0x40,0x5c,0x7c,0xa6,0xa7,0xa9,0xae,0xb0,0xb5,0xb6,0xb7,0x2020,0x2021,0x2030,0x2103,0x2105,0x2106,0x2109,0x2116,0x2122]);
export const nativeSentenceTerminals=Object.freeze([0x589,0x964,0x3002,0xff01,0xff1f,0xff61]);
export const nativeSentenceOperators=Object.freeze([0x2b,0x3c,0x3d,0x3e,0xac,0xb1,0xd7,0xf7,0x2211,0x221a,0x221e,0x222b,0x2248,0x2260,0x2264,0x2265]);
export const nativeSentenceShapes=Object.freeze([0x2022,0x25a1,0x25aa,0x25ab,0x25ca,0x25cf,0x25e6]);
export const nativeSentenceCurrencies=Object.freeze([0x24,0xa2,0xa3,0xa4,0xa5,0x9f2,0x9f3,0xe3f,0x20a0,0x20a2,0x20a3,0x20a4,0x20a6,0x20a7,0x20a8,0x20a9,0x20aa,0x20ab,0x20ac,0x20ad,0x20ae,0x20af]);
export const nativeSentenceDashes=Object.freeze([0x2d,0x2010,0x2012,0x2013,0x2014,0x2015,0x2212]);
const delimiters=new Set([...symbols,...nativeSentenceTerminals,...nativeSentenceOperators,...nativeSentenceShapes,...nativeSentenceCurrencies,...nativeSentenceDashes,0xa1,0xbf,0x2c,0x2f,0x3a,0x3b]);
export function isNativeSentenceSymbol(code){if(!Number.isInteger(code)||code<0||code>65535)throw invalid();return symbols.has(code);}
export function isNativeSentenceDelimiter(code){if(!Number.isInteger(code)||code<0||code>65535)throw invalid();return delimiters.has(code);}

/** 原CRT实际导入按公开Unicode十进制数字/White_Space判定，另含三种上标数字。 */
export function isNativeSentenceCrtDigit(code){if(!Number.isInteger(code)||code<0||code>65535)throw invalid();return code===0xb2||code===0xb3||code===0xb9||/^\p{Decimal_Number}$/u.test(String.fromCharCode(code));}
export function isNativeSentenceCrtSpace(code){if(!Number.isInteger(code)||code<0||code>65535)throw invalid();return /^\p{White_Space}$/u.test(String.fromCharCode(code));}
