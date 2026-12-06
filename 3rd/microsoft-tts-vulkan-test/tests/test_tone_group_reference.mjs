import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {readToneGroupReference, assertToneQuoteSingleGroups} from '../tone_group_reference.mjs';
import {thirdToneSandhi} from '../chinese_tone.mjs';

test('原第三声组参考核验完整计数、词组长度及独立变换', (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'aasc-tone-reference-'));
  t.after(() => fs.rmSync(directory, {recursive: true, force: true}));
  const manifest = {toneGroupTrace: {calls: 1, saved: 1, failed: 0}};
  const writeManifest = () => fs.writeFileSync(path.join(directory, 'capture-complete.json'), JSON.stringify(manifest));
  const file = path.join(directory, 'tone-group-1.txt');
  writeManifest();
  fs.writeFileSync(file, 'groups 2 3 1 2\nbefore 3 3 3\nafter 0 3 2 3\n');
  const [call] = readToneGroupReference(directory);
  assert.deepEqual(call.lengths, [1, 2]);
  assert.deepEqual(thirdToneSandhi(call.before, call.lengths), call.after);
  manifest.toneGroupTrace.saved = 0; writeManifest();
  assert.throws(() => readToneGroupReference(directory));
  manifest.toneGroupTrace.saved = 1; writeManifest();
  fs.writeFileSync(file, 'groups 2 3 1 1\nbefore 3 3 3\nafter 0 3 2 3\n');
  assert.throws(() => readToneGroupReference(directory));
  fs.writeFileSync(file, 'groups 2 3 1 2\nbefore 3 3 3\nafter 0 3 2 3');
  assert.throws(() => readToneGroupReference(directory));
});

test('受限单组对照严格核验韵律词音节数和调用顺序', () => {
  const calls = [{lengths: [2]}, {lengths: [1]}];
  const quotes = [{before: [{kind: 3, pronNonempty: 1, syllables: 1}, {kind: 0, pronNonempty: 1, syllables: 2}, {kind: 0, pronNonempty: 1, syllables: 1}]}];
  assert.doesNotThrow(() => assertToneQuoteSingleGroups(calls, quotes));
  assert.throws(() => assertToneQuoteSingleGroups([{lengths: [2, 1]}], quotes));
  assert.throws(() => assertToneQuoteSingleGroups([...calls].reverse(), quotes));
});

test('只有显式允许的完整零调用可为空，不接受残留文件或失败',()=>{
 const directory=fs.mkdtempSync(path.join(os.tmpdir(),'aasc-tone-empty-'));
 try{
  const manifest={toneGroupTrace:{calls:0,saved:0,failed:0}},save=()=>fs.writeFileSync(path.join(directory,'capture-complete.json'),JSON.stringify(manifest));save();
  assert.throws(()=>readToneGroupReference(directory));assert.deepEqual(readToneGroupReference(directory,{allowEmpty:true}),[]);
  manifest.toneGroupTrace.failed=1;save();assert.throws(()=>readToneGroupReference(directory,{allowEmpty:true}));
  manifest.toneGroupTrace.failed=0;save();fs.writeFileSync(path.join(directory,'tone-group-1.txt'),'unexpected');assert.throws(()=>readToneGroupReference(directory,{allowEmpty:true}));
 }finally{fs.rmSync(directory,{recursive:true,force:true});}
});
