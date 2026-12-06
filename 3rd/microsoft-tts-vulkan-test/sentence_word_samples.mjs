/** 词内专项人工输入，复用缩写全BMP组合并扩展状态转移和容量边界。 */
import {buildSentenceAbbreviationSamples} from './sentence_abbreviation_samples.mjs';
export function buildSentenceWordSamples(){
 const words=buildSentenceAbbreviationSamples(),alphabet="abAB1.'-()";let tails=[''];
 for(let length=1;length<=4;length++){
  tails=tails.flatMap(prefix=>[...alphabet].map(unit=>prefix+unit));
  for(const tail of tails)words.push('A'+tail,'1'+tail,"B'"+tail);
 }
 words.push("don't","rock'n'roll","O'Reilly","a'b.cd","a.b'c.","A.B.-cd.","A.B.(s)","abc(s)","abc(es)","abc(ing)","abc(S)","a(b)",'e.g.','U.S.A.','Dr. Smith.','3.14kg.',"12'34.",'12_','A\u2010B.','A\u2011B.');
 for(const length of [120,126,127,128,129,495,496,497,498,499])for(const tail of [".'b.","'b.c",'.B.-','(s)','__'])if(length+tail.length<=500)words.push('B'.repeat(length)+tail);
 return words;
}
