import test from 'node:test';
import assert from 'node:assert/strict';
import { nativeCrfCharacterContext } from '../native_crf_context.mjs';
test('CRF前后字符跨词、越过空词并保持UTF16顺序', () => {
  assert.deepEqual(nativeCrfCharacterContext(['南京', '', '银行', '行长', '来了'], 2), { previous: '京南^', next: '行长来' });
  assert.deepEqual(nativeCrfCharacterContext(['一', '二', '三', '四', '五', '六', '七'], 3), { previous: '三二一', next: '五六七' });
  assert.deepEqual(nativeCrfCharacterContext(['😀', '中', '😀'], 1), { previous: '\ude00\ud83d^', next: '😀^' });
  assert.deepEqual(nativeCrfCharacterContext([''], 0), { previous: '^^^', next: '^^^' });
  assert.throws(() => nativeCrfCharacterContext(['\0'], 0));
  assert.throws(() => nativeCrfCharacterContext(['中'], 1));
});

test('CRF模板显式接收折叠属性，缺失邻词使用原整词链范围边界', async () => {
  const { nativeCrfContextFeatures } = await import('../native_crf_context.mjs');
  const model = { templates: ['U00:Token.PreviousCharacters.GetCharacter(0)', 'U14:Token.PrevToken.CaseInsensitiveText',
    'U18:Token.NextToken.CaseInsensitiveText', 'U20:Token.NextToken.NextToken.NextToken.CaseInsensitiveText'], featureIndex: (text) => text === 'U18:hello' ? 7 : -1 };
  const features = nativeCrfContextFeatures(model, ['中', 'HELLO'], 0, ['中', 'hello']);
  assert.deepEqual(features.map((feature) => feature.text), ['U00:^', 'U14:_B-1', 'U18:hello', 'U20:_B+2']);
  assert.deepEqual(features.map((feature) => feature.index), [-1, -1, 7, -1]);
  assert.throws(() => nativeCrfContextFeatures(model, ['中'], 0, []));
  assert.throws(() => nativeCrfContextFeatures({ ...model, templates: ['U:Token.Unknown'] }, ['中'], 0, ['中']));
});
