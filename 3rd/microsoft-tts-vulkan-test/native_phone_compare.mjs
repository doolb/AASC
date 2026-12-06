/** 原1737a0音素等价比较：过滤重音标记，任意音节边界彼此等价。 */
import {loadLanguageResource} from './language_resources.mjs';
import {parseNativePhoneDefinitions} from './native_lexicon.mjs';
const invalid=()=>new Error('原音素比较输入或属性无效');
export function loadNativePhoneComparator(directory,language='ZhCN'){
  if(!['ZhCN','EnUS'].includes(language))throw invalid();
  const bytes=loadLanguageResource(directory,`MSTTSLoc${language}.dat`,'4b58a5296f5a4d4dbc817b524468fe8c','641b3f15ac812e4c8eab132a1aef81c3',65536);
  if(!bytes)return null;parseNativePhoneDefinitions(bytes);
  const flags=new Map();for(let at=8;at<bytes.length;at+=52)flags.set(bytes.readUInt16LE(at),bytes.readUInt32LE(at+48));
  return createNativePhoneComparator(flags);
}
export function createNativePhoneComparator(input){
  if(!(input instanceof Map)||!input.size||input.size>1024)throw invalid();const flags=new Map(input);
  for(const [id,value] of flags)if(!Number.isInteger(id)||id<1||id>65535||!Number.isInteger(value)||value<0||value>0xffffffff)throw invalid();
  const validate=(ids)=>{if(!Array.isArray(ids)||ids.length>384||ids.some(id=>!Number.isInteger(id)||!flags.has(id)))throw invalid();};
  const flag=id=>id===0?0:flags.get(id);
  return Object.freeze({entries:Object.freeze([...flags].map(([id,flags])=>Object.freeze({id,flags}))),
    matches(left,right,strict=false){
      validate(left);validate(right);if(typeof strict!=='boolean')throw invalid();
      let i=0,j=0;
      while(i<left.length||j<right.length){
        const a=left[i]??0,b=right[j]??0;
        if(!strict){
          const skipA=(flag(a)&0x30000000)!==0,skipB=(flag(b)&0x30000000)!==0;
          if(skipA)i++;if(skipB)j++;if(skipA||skipB)continue;
        }
        if(a!==b&&!((flag(a)&0x40000000)&&(flag(b)&0x40000000)))return false;
        i++;j++;
      }
      return true;
    }
  });
}
