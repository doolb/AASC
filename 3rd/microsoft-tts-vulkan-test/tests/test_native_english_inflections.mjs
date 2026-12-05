import test from 'node:test';
import assert from 'node:assert/strict';
import { createNativeEnglishInflections } from '../native_english_inflections.mjs';
test('特殊追加区分末标记、R特例、咝音与清浊音及原缓冲边界', () => {
  const labels = ['-','&','-SIL-','S','Z','R','D','T','V','W','DH','JH','AX','IH','P','A','1'];
  const names = new Map(labels.map((name,i) => [i+1,name])), flags = new Map(labels.map((name,i) => [i+1,name === '1' ? 0x10000000 : ['S','P','T'].includes(name) ? 2 : name === 'A' ? 1 : 10]));
  const engine = createNativeEnglishInflections(names, flags), phone = (...list) => list.map(name => String.fromCharCode(labels.indexOf(name)+1)).join('');
  assert.equal(engine.last(phone('A','-','1','&','-SIL-')), labels.indexOf('A')+1);
  assert.deepEqual(engine.append(phone('S'), 'S'), {status:0,phones:phone('S','AX','Z')});
  assert.equal(engine.append(phone('R'), 'S').phones, phone('R','Z'));
  assert.equal(engine.append(phone('P'), 'S').phones, phone('P','S'));
  assert.equal(engine.append(phone('T'), 'D').phones, phone('T','IH','D'));
  assert.equal(engine.append(phone('P'), 'D').phones, phone('P','T'));
  assert.equal(engine.append(phone('V'), 'D').phones, phone('V','D'));
  assert.equal(engine.append('', 'S').status, 0x80070057);
  const full = phone('S').repeat(383); assert.deepEqual(engine.append(full, 'S'), {status:0,phones:full});
  assert.equal(engine.append(full + phone('S'), 'S').status, 0x80070057);
  assert.throws(() => engine.append('\uffff','S'));
});
