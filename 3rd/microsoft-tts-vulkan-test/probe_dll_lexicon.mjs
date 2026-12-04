/** 原中英文词典的隔离对照，不把采样词条和返回数据写入 Git。 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { loadNativeLexicon } from './native_lexicon.mjs';
import { nativeEnglishToPhones } from './english_frontend.mjs';
import { parsePhoneTable } from './text_frontend.mjs';

async function main() {
  const project = path.dirname(fileURLToPath(import.meta.url)), source = path.resolve(project, '../tts-server');
  const modelDirectory = path.resolve(process.argv[2] || path.join(source, 'models/extracted'));
  const dll = path.join(source, 'wine/bin/Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll');
  const expectedHash = '83a48ebc4d19c633ee961a248125965887a95175d8bc5ffbdb8c8bbd865b04d5';
  if (createHash('sha256').update(fs.readFileSync(dll)).digest('hex') !== expectedHash) throw new Error('DLL 版本与已分析词典不符');
  const directory = fs.mkdtempSync(path.join(project, '.cache/dll-lexicon-')), exe = path.join(directory, 'lexicon-reference.exe');
  const build = spawnSync('x86_64-w64-mingw32-gcc', ['-O2', '-Wall', '-Wextra', '-Werror', '-o', exe,
    path.join(project, 'dll-lexicon-reference.c')], { encoding: 'utf8', timeout: 60000, env: { ...process.env, TMPDIR: directory } });
  if (build.status !== 0) throw new Error('词典参考探针编译失败，请检查 MinGW');
  const summaries = [], mismatches = [], mappingErrors = [];
  const phoneTable = parsePhoneTable(fs.readFileSync(path.join(modelDirectory, 'phones.txt'), 'utf8'));
  for (const language of ['EnUS', 'ZhCN']) {
    const begin = performance.now(), model = loadNativeLexicon(modelDirectory, language);
    const loadMs = performance.now() - begin;
    if (!model) throw new Error('未找到原发音词典');
    const words = language === 'EnUS' ? ['hello', 'HELLO', 'read', 'record', 'synthesis', 'computer', 'café',
      'opportunities', "don't", "we're", 'mother-in-law', 'OpenAI', 'unverifiedqwertyxyz', 'a'.repeat(127)] :
      ['你好', '展览馆', '小展览馆', '重庆', '银行', '厦门', '不是', '等等', '请你', '这是未登录词条测试', '你'.repeat(127)];
    const toWine = (file) => `Z:${file.replace(/\//gu, '\\')}`;
    const output = await new Promise((resolve, reject) => {
      const child = spawn('wine', [exe, toWine(dll), toWine(path.join(modelDirectory, `MSTTSLoc${language}.dat`))], {
        cwd: path.join(source, 'wine/bin'), env: { ...process.env, WINEPREFIX: path.join(source, 'wine/runtime/prefix'), WINEDEBUG: '-all' },
        stdio: ['pipe', 'pipe', 'pipe'] });
      let content = '', settled = false;
      const finish = (error) => {
        if (settled) return;
        settled = true; clearTimeout(timer);
        if (error) { child.kill('SIGKILL'); reject(error); } else resolve(content);
      };
      const timer = setTimeout(() => finish(new Error('词典参考探针超时')), 60000);
      child.on('error', () => finish(new Error('词典参考 Wine 不可用')));
      child.stdin.on('error', () => finish(new Error('词典参考通信失败')));
      child.stderr.on('data', () => {});
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk) => { content += chunk; if (content.length > 16 * 1024 * 1024) finish(new Error('词典参考输出过大')); });
      child.on('close', (code) => finish(code === 0 ? null : new Error('词典参考调用失败')));
      child.stdin.end(words.join('\n') + '\n');
    });
    const results = output.trim().split(/\r?\n/u).map((line) => JSON.parse(line));
    if (results.length < words.length + 1000) throw new Error('词典采样参考数量不足');
    const start = performance.now();
    let misses = 0, mapped = 0;
    for (const result of results) {
      const word = String.fromCharCode(...result.word);
      const expected = result.records?.map(({ kind, value }) => ({ kind, value: kind === 2 ? value : String.fromCharCode(...value) })) ?? null;
      let actual;
      try { actual = model.lookup(word); } catch { actual = 'error'; }
      if (expected === null) misses += 1;
      if (JSON.stringify(actual) !== JSON.stringify(expected)) mismatches.push({ language, word, actual, expected });
      if (language === 'EnUS' && expected !== null) {
        try {
          const phones = nativeEnglishToPhones(model.firstPronunciation(word));
          if (phones.some((phone) => !phoneTable.has(phone))) throw new Error('音素不在模型词表');
          mapped += 1;
        } catch { mappingErrors.push({ language, word }); }
      }
    }
    summaries.push({ language, cases: results.length, misses, mapped, loadMs, elapsedMs: performance.now() - start });
  }
  fs.writeFileSync(path.join(directory, 'report.json'), JSON.stringify({ dllSha256: expectedHash, summaries, mismatches, mappingErrors,
    scope: '原词典查找和记录，不等同上下文词性选择、中文分词或完整韵律' }, null, 2));
  console.log(JSON.stringify({ summaries, mismatches: mismatches.length, mappingErrors: mappingErrors.length, directory }));
  if (mismatches.length || mappingErrors.length) process.exitCode = 1;
}

main().catch((error) => { console.error(error.message); process.exitCode = 1; });
