import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {readKindPredicateReference} from '../kind_predicate_reference.mjs';
import {kindPredicateValues,kindPredicateOperators,kindPredicateNumbers,kindPredicateCount} from '../kind_predicate_samples.mjs';
test('原谓词参考严格校验样本顺序与结束计数',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'tts-predicate-ref-'));
  try{
    const manifest=path.join(dir,'capture-complete.json'),file=path.join(dir,'predicate-probe.txt');
    fs.writeFileSync(manifest,JSON.stringify({kindPredicateTrace:{calls:1,saved:1,failed:0}}));
    const rows=[`strings=${kindPredicateValues.length} operators=${kindPredicateOperators.length}`];
    for(const op of kindPredicateOperators)for(let i=0;i<kindPredicateValues.length;i++)for(let j=0;j<kindPredicateValues.length;j++)rows.push(`${op} ${i} ${j} 0`);
    for(let i=0;i<kindPredicateNumbers.length;i++)for(let j=0;j<kindPredicateNumbers.length;j++)rows.push(`1 ${i} ${j} 0`);
    const data=rows.join('\n')+'\n';fs.writeFileSync(file,data);assert.equal(readKindPredicateReference(dir).length,kindPredicateCount);
    fs.writeFileSync(file,data.replace('6 0 0 0','6 0 1 0'));assert.throws(()=>readKindPredicateReference(dir));
    fs.writeFileSync(file,data.slice(0,-1));assert.throws(()=>readKindPredicateReference(dir));
    fs.writeFileSync(file,data);fs.writeFileSync(manifest,JSON.stringify({kindPredicateTrace:{calls:1,saved:0,failed:1}}));assert.throws(()=>readKindPredicateReference(dir));
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
