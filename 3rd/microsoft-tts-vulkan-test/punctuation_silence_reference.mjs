/** 核验同次标点与静音阶段之间的原对象索引映射。 */
import fs from 'node:fs';
import path from 'node:path';
import { readPunctuationChainReference } from './punctuation_chain_reference.mjs';
import { readSilenceFullReference } from './silence_full_reference.mjs';
import { readSentenceEndReference } from './sentence_end_reference.mjs';
import { readQuoteChainReference } from './quote_chain_reference.mjs';
import { readQuoteRangesTrace } from './quote_ranges_trace.mjs';
import { readBoundaryChainReference } from './boundary_chain_reference.mjs';
const invalid=()=>new Error('标点到静音参考无效或不完整');
export function readPunctuationSilenceReference(directory){
  const origins=readQuoteRangesTrace(directory),punctuation=readPunctuationChainReference(directory),quotes=readQuoteChainReference(directory),sentenceEnd=readSentenceEndReference(directory),boundary=readBoundaryChainReference(directory),silence=readSilenceFullReference(directory),usedOrigin=new Set(),used=new Set(),usedQuote=new Set(),usedEnd=new Set(),usedBoundary=new Set();
  const result=silence.map((capture,index)=>{
    const file=path.join(directory,`punct-silence-map-${index+1}.txt`),stat=fs.statSync(file);
    if(!stat.isFile()||stat.size<1||stat.size>128*1024)throw invalid();
    const text=fs.readFileSync(file,'utf8');if(!text.endsWith('\n'))throw invalid();
    const lines=text.replace(/\r\n/gu,'\n').slice(0,-1).split('\n'),head=/^origin=(\d+) punct=(\d+) quote=(\d+) end=(\d+) boundary=(\d+) count=(\d+)$/u.exec(lines.shift());
    if(!head)throw invalid();const originNumber=Number(head[1]),number=Number(head[2]),quoteNumber=Number(head[3]),endNumber=Number(head[4]),boundaryNumber=Number(head[5]),count=Number(head[6]);
    if(originNumber<1||originNumber>origins.length||usedOrigin.has(originNumber)||origins[originNumber-1].words.length!==count||number<1||number>punctuation.length||used.has(number)||quoteNumber<1||quoteNumber>quotes.length||usedQuote.has(quoteNumber)||quotes[quoteNumber-1].before.length!==count||endNumber<1||endNumber>sentenceEnd.length||usedEnd.has(endNumber)||boundaryNumber<1||boundaryNumber>boundary.length||usedBoundary.has(boundaryNumber)||boundary[boundaryNumber-1].before.length!==count||count!==capture.before.length||lines.length!==count||sentenceEnd[endNumber-1].before.length!==count)throw invalid();
    usedOrigin.add(originNumber);used.add(number);usedQuote.add(quoteNumber);usedEnd.add(endNumber);usedBoundary.add(boundaryNumber);
    if(lines.some((line,i)=>!/^\d+$/u.test(line)||Number(line)!==i)||punctuation[number-1].after.length!==count)throw invalid();
    return {origin:origins[originNumber-1],punctuation:punctuation[number-1],quote:quotes[quoteNumber-1],sentenceEnd:sentenceEnd[endNumber-1],boundary:boundary[boundaryNumber-1],silence:capture};
  });
  if(usedOrigin.size!==origins.length||used.size!==punctuation.length||usedQuote.size!==quotes.length||usedEnd.size!==sentenceEnd.length||usedBoundary.size!==boundary.length)throw invalid();
  const maps=fs.readdirSync(directory).filter((name)=>/^punct-silence-map-\d+\.txt$/u.test(name));
  if(maps.length!==silence.length)throw invalid();
  return result;
}
