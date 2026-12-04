/** 对照人工输入下的原普通词文本变换。 */
import path from 'node:path';
import {readReferenceCapture} from './reference_compare.mjs';
import {readWordTextReference,wordTextReferenceInput} from './word_text_reference.mjs';
import {transformNativeWordText} from './native_word_text.mjs';
try {
  if(!process.argv[2])throw new Error('请提供隔离参考目录');
  const directory=path.resolve(process.argv[2]);readReferenceCapture(directory,{requireComplete:true});
  const outputs=readWordTextReference(directory);
  for(let index=0;index<outputs.length;index++)if(transformNativeWordText(wordTextReferenceInput(index))!==outputs[index])throw new Error(`原普通词文本不一致：样本 ${index}`);
  console.log(JSON.stringify({cases:outputs.length,matched:true,scope:'原普通词文本局部变换；不代表词构造其他分支'}));
}catch(error){console.error(error.message);process.exitCode=1;}
