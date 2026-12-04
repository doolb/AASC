/** 根据本机授权模板生成隔离对照输入，不提交生成的内容。 */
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
  const patterns = model.createTemplateMatcher().templateKeys(), rows = [];
  const hex = (text) => Array.from({ length: text.length }, (_, index) => text.charCodeAt(index).toString(16).padStart(4, '0')).join('');
  for (const pattern of patterns) {
    const parts = pattern.split(',');
    if (parts.length !== 2) continue;
    for (const value of ['甲', 'ABC', '1', '*', '😀']) {
      const words = parts.map((part) => part.replace('*', value));
      if (words.some((word) => !word || word.length > 100 || word.includes('\0'))) continue;
      for (let mode = 0; mode < 7; mode += 1) rows.push(`${hex(words[0])}\t${hex(words[1])}\t${mode}`);
    }
  }
  if (!rows.length || rows.length > 20000) throw new Error('原候选参考输入超出范围');
  fs.writeFileSync(path.join(directory, 'post-rule-input.txt'), rows.join('\n') + '\n');
  console.log(`原候选参考输入：${rows.length} 组`);
} catch (error) { console.error(error.message); process.exitCode = 1; }
