/** 读取原后分词词链前后状态并核验专用结束清单。 */
import fs from 'node:fs';
import path from 'node:path';
const invalid=()=>new Error('原后分词词链追踪无效或不完整');
const decode=(hex)=>{
  if (hex.length%4 || hex.length>2048 || /[^0-9a-f]/u.test(hex)) throw invalid();
  let text='';for(let at=0;at<hex.length;at+=4)text+=String.fromCharCode(parseInt(hex.slice(at,at+4),16));
  if (!text || text.includes('\0')) throw invalid(); return text;
};
function readWords(file) {
  const stat=fs.statSync(file); if (!stat.isFile() || stat.size<1 || stat.size>4*1024*1024) throw invalid();
  const text=fs.readFileSync(file,'utf8');if(!text.endsWith('\n'))throw invalid();
  const lines=text.replace(/\r\n/gu,'\n').slice(0,-1).split('\n'),header=/^count=(\d+)$/u.exec(lines.shift());
  if (!header || Number(header[1])<1 || Number(header[1])>1024 || Number(header[1])!==lines.length) throw invalid();
  return lines.map((line)=>{
    const match=/^kind=(\d+) tag=(\d+) start=(\d+) length=(\d+) attr=([01]) text=([0-9a-f]+)$/u.exec(line);
    if(!match)throw invalid();
    const [kind,tag,start,sourceLength]=match.slice(1,5).map(Number);
    if (![kind,tag,start,sourceLength].every(Number.isSafeInteger) || kind>0xffffffff || tag>65535 || start>0xffffffff || sourceLength>0xffffffff) throw invalid();
    return {text:decode(match[6]),kind,tag,start,sourceLength,hasAttribute:match[5]==='1'};
  });
}
export function readPostRewriteReference(directory) {
  const completion=JSON.parse(fs.readFileSync(path.join(directory,'capture-complete.json'),'utf8')),trace=completion.postRewriteTrace;
  if(!trace || !Number.isInteger(trace.calls) || trace.calls<1 || trace.calls>64 || trace.saved!==trace.calls || trace.failed!==0)throw invalid();
  const records=Array.from({length:trace.calls},(_,at)=>({
    before:readWords(path.join(directory,`post-rewrite-before-${at+1}.txt`)),
    after:readWords(path.join(directory,`post-rewrite-after-${at+1}.txt`))
  }));
  const sample=path.join(directory,'post-rewrite-input.txt');
  if(fs.existsSync(sample)) {
    const data=fs.readFileSync(sample,'utf8'),match=/^([0-9a-f]+)\t([0-9a-f]+)\n$/u.exec(data);
    if(!match)throw invalid();
    const first=decode(match[1]),second=decode(match[2]),before=records[0].before;
    if(!before.some((word,index)=>word.text===first && before[index+1]?.text===second))throw invalid();
  }
  return records;
}
