/** 原标点阶段前后链表及完整性校验。 */
import fs from 'node:fs';
import path from 'node:path';
const invalid = () => new Error('原标点词链参考无效或不完整');
export function readPunctuationChainReference(directory) {
  const completion = JSON.parse(fs.readFileSync(path.join(directory, 'capture-complete.json'), 'utf8'));
  const trace = completion.punctuationChainTrace;
  if (!trace || !Number.isInteger(trace.calls) || trace.calls < 1 || trace.calls > 64 || trace.saved !== trace.calls || trace.failed !== 0) throw invalid();
  return Array.from({length:trace.calls},(_,i) => {
    const file=path.join(directory,`punctuation-chain-${i+1}.txt`), stat=fs.statSync(file);
    if(!stat.isFile() || stat.size<1 || stat.size>1024*1024)throw invalid();
    const text=fs.readFileSync(file,'utf8');if(!text.endsWith('\n'))throw invalid();
    const lines=text.replace(/\r\n/gu,'\n').slice(0,-1).split('\n');
    const header=/^table=(\d+) sentence=(-?\d+) end=([01]) status=(-?\d+) before=(\d+) after=(\d+)$/u.exec(lines.shift());
    if(!header)throw invalid();const [,tableCount,sentenceType,endMode,status,beforeCount,afterCount]=header.map(Number);
    if(beforeCount<1 || beforeCount>1024 || afterCount<1 || afterCount>1024 || lines.length!==beforeCount+afterCount)throw invalid();
    const words=lines.map((line)=>{
      const fields=line.split(' ');if(fields.length!==12 || fields.some((field)=>!/^[-]?\d+$/u.test(field)))throw invalid();
      const [kind,subtype,skip,special,attributeType,guardA,guardB,hasPron,state,level,marker,stateLocked]=fields.map(Number);
      if(fields.some((field)=>!Number.isSafeInteger(Number(field))))throw invalid();
      return {kind,subtype,skip,special,attributeType,guardA,guardB,hasPron,state,level,marker,stateLocked};
    });
    return {options:{tableCount,sentenceType,endMode},status,before:words.slice(0,beforeCount),after:words.slice(beforeCount)};
  });
}
