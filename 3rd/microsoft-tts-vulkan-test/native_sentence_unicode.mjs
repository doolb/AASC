/** 原1ee684的码点属性查询；只读取现有本地语言资源，不执行DLL或参考。 */
import {loadLanguageResource} from './language_resources.mjs';
const TYPE='0af5e4f6b88354478cc9d1f772268bf8',INSTANCE='a3a5b9802aa8204f885e5ca16aa05005';
const invalid=()=>new Error('原句子Unicode资源无效或尚未覆盖');
export function parseNativeSentenceUnicode(input){
 if(!Buffer.isBuffer(input)||input.length<4||input.length>2*1024*1024)throw invalid();
 const bytes=Buffer.from(input),count=bytes.readUInt32LE(),pool=4+count*16;
 if(count>65536||pool>bytes.length||(bytes.length-pool)%2)throw invalid();
 const records=[],strings=new Map();
 const decode=offset=>{
  if(strings.has(offset))return strings.get(offset);
  if(offset%2||offset>=bytes.length-pool)throw invalid();
  let end=pool+offset;while(end+2<=bytes.length&&bytes.readUInt16LE(end)!==0&&end-pool-offset<=4096)end+=2;
  if(end+2>bytes.length||end-pool-offset>4096)throw invalid();
  const value=bytes.toString('utf16le',pool+offset,end);strings.set(offset,value);return value;
 };
 let hash=14695981039346656037n;
 for(let index=0;index<count;index++){
  const start=4+index*16,code=bytes.readUInt32LE(start),flags=bytes.readUInt16LE(start+4);
  // 原键是BMP码元或两码元按high<<16|low打包，不是普通Unicode标量。
  const high=code>>>16,low=code&65535;
  if(code>65535&&!(high>=0xd800&&high<=0xdbff&&low>=0xdc00&&low<=0xdfff)||index&&code<=records.at(-1).code||bytes.readUInt16LE(start+6)!==0)throw invalid();
  records.push(Object.freeze({code,flags,primary:decode(bytes.readUInt32LE(start+8)),secondary:decode(bytes.readUInt32LE(start+12))}));
  // 原装载器将16字节序列化记录扩为20字节，新增末字段零值；不导出原表。
  for(let at=0;at<20;at++)hash=BigInt.asUintN(64,(hash^BigInt(at<16?bytes[start+at]:0))*1099511628211n);
 }
 return Object.freeze({count,guid:INSTANCE,recordHash:hash.toString(16).padStart(16,'0'),query(code){
  if(!Number.isInteger(code)||code<0||code>0xffffffff)throw invalid();
  let lower=0,upper=records.length-1;while(lower<=upper){const middle=(lower+upper)>>>1,record=records[middle];if(code<record.code)upper=middle-1;else if(code>record.code)lower=middle+1;else return record;}return null;
 }});
}
export function loadNativeSentenceUnicode(directory,language='ZhCN'){
 if(!['ZhCN','EnUS'].includes(language))throw invalid();
 const bytes=loadLanguageResource(directory,`MSTTSLoc${language}.dat`,TYPE,INSTANCE,2*1024*1024);
 return bytes?parseNativeSentenceUnicode(bytes):null;
}
