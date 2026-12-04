/** 原句子扫描器空白谓词；不依赖Wine或DLL。 */
import {isNativeTnSpace} from './native_tn_network.mjs';
export function isNativeSentenceSpace(code){
  if(!Number.isInteger(code)||code<0||code>65535)throw new Error('原句子空白字符无效');
  return isNativeTnSpace(code)||(code>=1&&code<=31)||(code>=127&&code<=159)||code===0x200b||code===0x2060||code===0x2420||(code>=0x2422&&code<=0x2424);
}
