import test from 'node:test';
import assert from 'node:assert/strict';
import { createNativeCompoundStem } from '../native_compound_stem.mjs';
test('词根按原最大变体去重并保留筛选顺序及非负返回约定', () => {
  const lexicon = { pronunciations: (word) => word === 'none' ? [] : [
    { flags: 0x4000, phones: 'a', groups: [[1,3],[3],[2,6]] },
    { flags: 0x4000, phones: 'b', groups: [[4]] }, { flags: 0, phones: 'c', groups: [] }
  ] }, definitions = { hasBase: (id) => id !== 2 }, selector = { select: (_word, phones) => Number(phones === 'a') };
  const model = createNativeCompoundStem({ lexicon, definitions, selector }), result = model.lookup('word');
  assert.deepEqual(result.kept, [{ phones: 'a', attribute: 3 }, { phones: 'a', attribute: 6 }]);
  assert.equal(result.status, 0); assert.equal(result.queries.length, 3);
  assert.equal(model.lookup('none').status, -2147188713);
  assert.throws(() => model.lookup('Word'));
  assert.throws(() => createNativeCompoundStem({ lexicon, definitions, selector: null }));
});
