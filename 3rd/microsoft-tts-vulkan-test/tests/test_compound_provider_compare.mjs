import test from 'node:test';
import assert from 'node:assert/strict';
import { compareCompoundProviderLookups } from '../compound_provider_compare.mjs';

test('第一提供器逐项核验词典状态，缺少同次查询和未知状态失败', () => {
  const lexicon = { lookup: (word) => word === 'word' ? [] : null };
  const candidates = [{ lookups: [{ method: 0, status: 0, text: 'word' }, { method: 0, status: -2147188713, text: 'none' }, { method: 1, status: 0, text: 'word' }] }];
  assert.deepEqual(compareCompoundProviderLookups(candidates, lexicon), { checked: 2, other: 1, stems: 0, stemLex: 0, selectors: 0, survivors: 0, morphs: 0, morphOutputs: 0, applications: 0 });
  assert.equal(compareCompoundProviderLookups([...candidates, { lookups: [{ method: 2, status: 0, text: 'base' }] }], lexicon).stems, 1);
  assert.equal(compareCompoundProviderLookups([...candidates, { lookups: [{ method: 2, status: 1, text: 'base' }] }], lexicon).stems, 1);
  assert.equal(compareCompoundProviderLookups([...candidates, { lookups: [{ method: 3, status: 0, text: 'word', flags: 0x4000, filter: 0, language: 1033 }] }], lexicon).stemLex, 1);
  assert.throws(() => compareCompoundProviderLookups([...candidates, { lookups: [{ method: 3, status: 0, text: 'word', flags: 1, filter: 0, language: 1033 }] }], lexicon));
  assert.equal(compareCompoundProviderLookups([...candidates, { lookups: [{ method: 4, status: 1, text: 'word' }, { method: 5, status: 1, text: '' }] }], lexicon).selectors, 1);
  assert.throws(() => compareCompoundProviderLookups([{}], lexicon));
  assert.throws(() => compareCompoundProviderLookups([{ lookups: [] }], lexicon));
  assert.throws(() => compareCompoundProviderLookups([{ lookups: [{ method: 0, status: 0, text: 'none' }] }], lexicon));
  assert.throws(() => compareCompoundProviderLookups([{ lookups: [{ method: 0, status: 1, text: 'word' }] }], lexicon));
});
