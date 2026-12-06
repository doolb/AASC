/** 晓晓句界运行时配置只来自既有本地语言资源，不读取DLL或参考捕获。 */
import {loadNativeSentenceSpecialResource} from './native_sentence_special_resource.mjs';
import {loadNativeSentenceUnicode} from './native_sentence_unicode.mjs';
import {createNativeSentenceAbbreviation} from './native_sentence_abbreviation.mjs';
export function loadNativeSentenceLanguage(directory){
 const special=loadNativeSentenceSpecialResource(directory),unicode=loadNativeSentenceUnicode(directory);
 if(!special||!unicode||special.groups.length!==12||special.groups.some((group,index)=>![9,11].includes(index)&&group.length))throw new Error('晓晓原句界语言资源缺失或尚未覆盖');
 const abbreviation=createNativeSentenceAbbreviation({otherListsAbsent:true,language:2052,unicodeVowel:code=>!!(unicode.query(code)?.flags&1)});
 return Object.freeze({language:2052,mode:0,groupBrackets:true,wordMode:false,otherListsAbsent:true,special,abbreviation});
}
