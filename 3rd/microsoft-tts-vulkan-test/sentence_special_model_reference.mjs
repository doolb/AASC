/** 校验原语言对象特殊词表的摘要和索引结果，不读取词表内容。 */
import fs from 'node:fs';import path from 'node:path';
const invalid=()=>new Error('原句子特殊词资源参考无效或不完整');
export function readSentenceSpecialModelReference(directory){
  const trace=JSON.parse(fs.readFileSync(path.join(directory,'capture-complete.json'),'utf8')).sentenceBreakTrace;
  if(!trace||trace.calls!==1||trace.saved!==1||trace.failed!==0)throw invalid();
  const file=path.join(directory,'sentence-special-model-reference.txt'),stat=fs.statSync(file);if(!stat.isFile()||stat.size<1||stat.size>1024*1024)throw invalid();
  const raw=fs.readFileSync(file,'utf8');if(!raw.endsWith('\n'))throw invalid();const lines=raw.replace(/\r\n/gu,'\n').slice(0,-1).split('\n');
  const head=/^entries=(\d+) alternatives=(\d+) hash1=([0-9a-f]{16}) hash2=([0-9a-f]{16}) cases=(\d+)$/u.exec(lines.shift());if(!head)throw invalid();
  const entries=Number(head[1]),alternatives=Number(head[2]),cases=Number(head[5]);
  if(!entries||entries>1024||!alternatives||alternatives>1024||cases!==entries*5||lines.length!==cases)throw invalid();
  const results=lines.map((line,index)=>{const m=/^(\d+) (\d+) (-?\d+)$/u.exec(line);if(!m||Number(m[1])!==Math.floor(index/5)||Number(m[2])!==index%5)throw invalid();
    const result=Number(m[3]);if(!Number.isInteger(result)||result < -1||result>512)throw invalid();return result;});
  return {entries,alternatives,hash1:head[3],hash2:head[4],results};
}
