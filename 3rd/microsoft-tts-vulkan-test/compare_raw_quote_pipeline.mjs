/** 同次核验请求文本至范围构造的受限连接；范围类别仅作已验证的等效化。 */
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {readInputRawReference} from './input_raw_reference.mjs';
import {readPostOriginReference} from './post_origin_reference.mjs';
import {readPostProsodyReference} from './post_prosody_reference.mjs';
import {readQuoteRangesTrace} from './quote_ranges_trace.mjs';
import {prepareNativeInputText} from './native_input_prepare.mjs';
import {compareProsodyPipeline} from './compare_prosody_pipeline.mjs';
import {loadNativeQuotePatterns,buildNativeQuoteRanges} from './native_quote_ranges.mjs';
import {loadNativePostPipeline} from './native_post_pipeline.mjs';
import {buildNativeQuoteWordsFromText} from './native_quote_text.mjs';
const project=path.dirname(fileURLToPath(import.meta.url));
try {
  if(!process.argv[2])throw new Error('请提供隔离参考目录');
  const directory=path.resolve(process.argv[2]);
  const models=path.resolve(process.argv[3]||path.join(project,'../tts-server/models/extracted'));
  const raw=readInputRawReference(directory),origin=readPostOriginReference(directory);
  const request=JSON.parse(fs.readFileSync(path.join(directory,'request.json'),'utf8'));
  if(raw.length!==1||origin.length!==1||typeof request.text!=='string'||request.text!==raw[0])throw new Error('请求文本与原XML文本不一致或包含多段');
  if(prepareNativeInputText(raw[0],{additionalMappingsAbsent:true})!==origin[0].source)throw new Error('原输入映射与独立重建不一致');
  const upstream=compareProsodyPipeline(directory,models);
  const prosody=readPostProsodyReference(directory),ranges=readQuoteRangesTrace(directory);
  if(prosody.length!==1||ranges.length!==1||ranges[0].status<0)throw new Error('仅覆盖单段成功的范围构造');
  const words=ranges[0].words;
  if(words[0]?.kind!==3||words[0].text!==' '||words.slice(1).some((word)=>![0,1].includes(word.kind))||
      JSON.stringify(words.slice(1).map((word)=>word.text))!==JSON.stringify(prosody[0]))throw new Error('韵律入口与范围入口词链不一致或含未覆盖词类别');
  const patterns=loadNativeQuotePatterns(models);
  if(JSON.stringify(patterns)!==JSON.stringify(ranges[0].patterns))throw new Error('范围符号资源不一致');
  const independent=loadNativePostPipeline(models,{otherRecognizersInactive:true}).prepareProsody(origin[0].source,{normalizerAttributesAbsent:true});
  const groups=buildNativeQuoteRanges(buildNativeQuoteWordsFromText(independent.prosodyWords),patterns);
  if(JSON.stringify(groups)!==JSON.stringify(ranges[0].groups))throw new Error('独立范围构造不一致');
  console.log(JSON.stringify({...upstream,rawCodeUnits:raw[0].length,rangeWords:words.length,groups:groups.length,
    scope:'普通请求至范围词文本与范围构造；范围类别等效化，未覆盖真实词类别、独立音素和完整韵律'}));
} catch(error) { console.error(error.message);process.exitCode=1; }
