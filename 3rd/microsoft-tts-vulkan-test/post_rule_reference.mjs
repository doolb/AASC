/** 严格读取原候选选择的隔离批量输入和结果。 */
import fs from 'node:fs';
import path from 'node:path';
const invalid = () => new Error('原后分词候选参考无效或不完整');
const decode = (hex, maximum = 512) => {
  if (hex.length % 4 || hex.length > maximum * 4 || /[^0-9a-f]/u.test(hex)) throw invalid();
  let text = '';
  for (let at=0; at<hex.length; at+=4) text += String.fromCharCode(parseInt(hex.slice(at,at+4),16));
  if (text.includes('\0')) throw invalid();
  return text;
};
const lines = (file) => {
  const stat = fs.statSync(file);
  if (!stat.isFile() || stat.size < 1 || stat.size > 16 * 1024 * 1024) throw invalid();
  const text = fs.readFileSync(file,'utf8');
  if (!text.endsWith('\n')) throw invalid();
  return text.replace(/\r\n/gu,'\n').slice(0,-1).split('\n');
};
export function readPostRuleReference(directory) {
  const completion=JSON.parse(fs.readFileSync(path.join(directory,'capture-complete.json'),'utf8'));
  const trace=completion.postRuleTrace;
  if (!trace || !Number.isInteger(trace.calls) || trace.calls<1 || trace.calls>20000 || trace.saved!==trace.calls || trace.failed!==0) throw invalid();
  const inputs=lines(path.join(directory,'post-rule-input.txt')), outputs=lines(path.join(directory,'post-rule-reference.txt'));
  if (inputs.length!==trace.calls || outputs.length!==trace.calls) throw invalid();
  return outputs.map((line,position) => {
    const input=/^([0-9a-f]+)\t([0-9a-f]+)\t([0-6])$/u.exec(inputs[position]);
    const output=/^case=(\d+) status=([01]) index=(-?\d+) pattern=([0-9a-f]*)((?: cap=[0-9a-f]*){5})$/u.exec(line);
    if (!input || !output || Number(output[1])!==position) throw invalid();
    const first=decode(input[1],100), second=decode(input[2],100), index=Number(output[3]), pattern=decode(output[4]);
    const captures=[...output[5].matchAll(/ cap=([0-9a-f]*)/gu)].map((value)=>decode(value[1])).filter(Boolean);
    if (!first || !second || !Number.isSafeInteger(index) || index < -1 || index > 1000000 ||
        (output[2]==='0' && (index<0 || !pattern))) throw invalid();
    return Object.freeze({ first, second, mode:Number(input[3]),
      result:output[2]==='0' ? { index,pattern,captures } : null });
  });
}
