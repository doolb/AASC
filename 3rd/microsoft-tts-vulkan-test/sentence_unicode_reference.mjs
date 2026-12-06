/** 原实际非空配置全BMP参考的完整性检查，不允许零调用冒充覆盖。 */
import fs from 'node:fs';import path from 'node:path';
import {readSentenceLanguageReference} from './sentence_language_reference.mjs';
const invalid=()=>new Error('原句子Unicode参考无效或不完整');
export function parseSentenceUnicodeReference(raw){
 if(typeof raw!=='string'||raw.length>70000)throw invalid();
 const match=/^records=(\d+) hash=([a-f0-9]{16}) guid=([a-f0-9]{32}) cases=65536\r?\n([013]{65536})\r?\n$/u.exec(raw);
 if(!match||Number(match[1])>65536)throw invalid();const values=match[4];
 return Object.freeze({count:Number(match[1]),recordHash:match[2],guid:match[3],valueAt(code){if(!Number.isInteger(code)||code<0||code>65535)throw invalid();return Number(values[code]);}});
}
export function readSentenceUnicodeReference(directory){
 if(!readSentenceLanguageReference(directory).phoneConfigPresent)throw invalid();
 const file=path.join(directory,'sentence-unicode-reference.txt'),stat=fs.statSync(file);if(!stat.isFile()||stat.size<1||stat.size>70000)throw invalid();
 return parseSentenceUnicodeReference(fs.readFileSync(file,'utf8'));
}
