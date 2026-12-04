/** 根据本机授权资源生成隔离参考输入；不得提交生成的词或追踪。 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadNativePostWordbreaker } from './native_post_wordbreaker.mjs';
const project = path.dirname(fileURLToPath(import.meta.url));
try {
  if (!process.argv[2]) throw new Error('请提供隔离参考目录');
  const directory = path.resolve(process.argv[2]);
  const model = loadNativePostWordbreaker(path.join(project, '../tts-server/models/extracted'));
  if (!model) throw new Error('缺少原中文后分词资源');
  const keys = model.createTemplateMatcher().templateKeys();
  if (!keys.length) throw new Error('原后分词资源缺少单星模板');
  const samples = new Set();
  for (const key of keys) {
    for (const value of ['甲', '你好', 'A1', '', ',', '甲,乙', '12']) {
      for (const suffix of ['', ',尾']) samples.add(key.replace('*', value) + suffix);
    }
  }
  let seed = 0x6d35c27;
  const random = (limit) => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed % limit; };
  const characters = ['甲', '乙', 'a', '1', ',', '。', '😀', '-', ' '];
  for (let index = 0; index < 10000; index += 1) {
    const key = keys[random(keys.length)]; let value = '', suffix = '';
    for (let item = 0, count = random(8); item < count; item += 1) value += characters[random(characters.length)];
    for (let item = 0, count = random(5); item < count; item += 1) suffix += characters[random(characters.length)];
    samples.add(key.replace('*', value) + suffix);
  }
  for (const key of keys) {
    for (const value of ['*', '甲*', '*乙', '甲*乙', '**', '*甲*']) {
      for (const suffix of ['', ',尾']) samples.add(key.replace('*', value) + suffix);
    }
  }
  seed = 0xc17492e1;
  const starCharacters = ['甲', 'a', '1', ',', '。', '😀', '-', ' ', '*'];
  for (let index = 0; index < 5000; index += 1) {
    const key = keys[random(keys.length)]; let value = '*', suffix = '';
    for (let item = 0, count = random(8); item < count; item += 1) value += starCharacters[random(starCharacters.length)];
    for (let item = 0, count = random(5); item < count; item += 1) suffix += starCharacters[random(starCharacters.length)];
    samples.add(key.replace('*', value) + suffix);
  }
  const hex = (text) => Array.from({ length: text.length }, (_, index) => text.charCodeAt(index).toString(16).padStart(4, '0')).join('');
  const values = [...samples];
  if (values.length > 20000 || values.some((value) => !value || value.length > 512 || value.includes('\0'))) throw new Error('模板参考输入超出范围');
  fs.writeFileSync(path.join(directory, 'post-template-input.txt'), values.map(hex).join('\n') + '\n');
  console.log(`模板参考输入：${values.length} 组`);
} catch (error) { console.error(error.message); process.exitCode = 1; }
