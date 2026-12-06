/** 对照同次参考中的受限英文短句及编码器输入。 */
import assert from 'node:assert/strict';
import fs from 'node:fs';import path from 'node:path';import {fileURLToPath} from 'node:url';import {spawnSync} from 'node:child_process';
import {readQuoteChainReference} from './quote_chain_reference.mjs';import {assertNativeEncoderTensors} from './native_encoder_reference.mjs';
import {loadNativeEnglishPhraseEncoder} from './native_english_phrase_encoder.mjs';
const project=path.dirname(fileURLToPath(import.meta.url));
try{
  if(!process.argv[2])throw new Error('请提供同次组合参考目录');
  const directory=path.resolve(process.argv[2]),models=path.resolve(process.argv[3]||path.join(project,'../tts-server/models/extracted'));
  const request=JSON.parse(fs.readFileSync(path.join(directory,'request.json'),'utf8'));
  if(request.voice!=='Microsoft Xiaoxiao'||request.speed!==0)throw new Error('仅覆盖晓晓默认语速');
  const comparison=spawnSync(process.execPath,[path.join(project,'compare_cross_word_pipeline.mjs'),directory,models,'--include-special'],{encoding:'utf8',timeout:60000});
  if(comparison.status!==0)throw new Error('原词链及源发音对照失败');
  const summary=JSON.parse(comparison.stdout);if(summary.words<1||summary.words>64||summary.matched!==summary.words||summary.skipped!==0)throw new Error('短句中含未覆盖发音');
  const native=loadNativeEnglishPhraseEncoder(models).prepare(request.text),quotes=readQuoteChainReference(directory);
  if(quotes.length!==1)throw new Error('原词对象段数不一致');const words=quotes[0].before.filter((word)=>word.kind===0&&word.pronNonempty);
  if(words.length!==native.words.length||native.words.some((word,index)=>JSON.stringify(word.backendIds)!==JSON.stringify(words[index].pronCodes)))throw new Error('原词对象后端码不一致');
  assert.deepEqual(quotes[0].before.map(({pronCodes,...word})=>word),native.prosodyBeforeQuote,'原完整韵律入口状态不一致');
  assertNativeEncoderTensors(directory,native);
  console.log(JSON.stringify({words:words.length,encoderIds:native.ids.length,matched:true,scope:'普通英文单句、原词链、后端码、完整默认韵律入口及模型输入；其他语法及生产验收未覆盖'}));
}catch(error){console.error(error.message);process.exitCode=1;}
