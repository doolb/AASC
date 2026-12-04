import test from 'node:test';
import assert from 'node:assert/strict';
import { buildNativeWordChain } from '../native_word_chain.mjs';

test('白名单覆盖部分普通词并保留左右裁剪和重复命中', () => {
  const text = '甲乙丙丁戊己庚', words = [{ start: 0, length: 3 }, { start: 3, length: 2 }, { start: 5, length: 2 }];
  assert.deepEqual(buildNativeWordChain(text, words, [[1, 3], [5, 1]], { otherRecognizersInactive: true }), [
    { type: 0, text: '甲', category: '' }, { type: 1, text: '乙丙丁', category: 'WhiteListNER' },
    { type: 0, text: '戊', category: '' }, { type: 1, text: '己', category: 'WhiteListNER' },
    { type: 0, text: '庚', category: '' }
  ]);
});

test('研究词链拒绝未确认的其他识别器及非法白名单范围', () => {
  const words = [{ start: 0, length: 2 }];
  assert.throws(() => buildNativeWordChain('甲乙', words, []));
  assert.throws(() => buildNativeWordChain('甲乙', words, [[0, 2], [1, 1]], { otherRecognizersInactive: true }));
  assert.throws(() => buildNativeWordChain('甲乙', words, [[2, 1]], { otherRecognizersInactive: true }));
});

test('白名单间隙中按顺序插入连续实体并校验预算与结果', () => {
  const text = '甲乙丙丁戊己', words = [{ start: 0, length: 6 }];
  const findEntity = (input) => { const index = input.indexOf('乙'); return index < 0 ? null : { start: index, length: 1, category: 'sp:test' }; };
  assert.deepEqual(buildNativeWordChain(text, words, [[3, 1]], { otherRecognizersInactive: true, findEntity }), [
    { type: 0, text: '甲', category: '' }, { type: 1, text: '乙', category: 'sp:test' },
    { type: 0, text: '丙', category: '' }, { type: 1, text: '丁', category: 'WhiteListNER' },
    { type: 0, text: '戊己', category: '' }
  ]);
  assert.throws(() => buildNativeWordChain('乙乙', [{ start: 0, length: 2 }], [],
    { otherRecognizersInactive: true, findEntity, maximumEntities: 1 }), /预算/u);
  assert.throws(() => buildNativeWordChain('甲', [{ start: 0, length: 1 }], [],
    { otherRecognizersInactive: true, findEntity: () => ({ start: 0, length: 0, category: 'x' }) }), /无效/u);
});

test('初始词链的显式标签模式传播实体POS并保留其他词的哨兵', () => {
  const text = '甲乙丙', words = [{ start: 0, length: 3 }];
  const findEntity = (input) => input.includes('乙') ? { start: input.indexOf('乙'), length: 1, category: 'sp:test', tag: 81 } : null;
  assert.deepEqual(buildNativeWordChain(text, words, [[2, 1]], { otherRecognizersInactive: true, findEntity, includeTags: true }), [
    { type: 0, text: '甲', category: '', tag: 65535 }, { type: 1, text: '乙', category: 'sp:test', tag: 81 },
    { type: 1, text: '丙', category: 'WhiteListNER', tag: 65535 }
  ]);
  assert.throws(() => buildNativeWordChain('乙', [{ start: 0, length: 1 }], [], { otherRecognizersInactive: true,
    findEntity: () => ({ start: 0, length: 1, category: 'sp:test' }), includeTags: true }), /标签/u);
});

test('显式跨度模式保留裁剪词、实体和白名单的 UTF16 来源位置', async () => {
  const {buildNativePostOrigin}=await import('../native_post_origin.mjs');
  const text='甲😀乙丙', words=[{start:0,length:5}];
  const findEntity=(input)=>input.includes('😀')?{start:input.indexOf('😀'),length:2,category:'sp:test',tag:81}:null;
  const chain=buildNativeWordChain(text,words,[[4,1]],{otherRecognizersInactive:true,findEntity,includeTags:true,includeOffsets:true});
  assert.deepEqual(chain,[
    {type:0,text:'甲',category:'',tag:65535,start:0,length:1},
    {type:1,text:'😀',category:'sp:test',tag:81,start:1,length:2},
    {type:0,text:'乙',category:'',tag:65535,start:3,length:1},
    {type:1,text:'丙',category:'WhiteListNER',tag:65535,start:4,length:1}
  ]);
  assert.deepEqual(buildNativePostOrigin(text,chain,{base:100}),[
    {text:'甲',kind:0,tag:65535,start:100,sourceLength:1,hasAttribute:false},
    {text:'😀',kind:0,tag:81,start:101,sourceLength:2,hasAttribute:true},
    {text:'乙',kind:0,tag:65535,start:103,sourceLength:1,hasAttribute:false},
    {text:'丙',kind:0,tag:65535,start:104,sourceLength:1,hasAttribute:true}
  ]);
  assert.throws(()=>buildNativePostOrigin(text,[{...chain[0],start:1}],{base:100}),/无效/u);
  assert.throws(()=>buildNativePostOrigin(text,[{...chain[0],tag:undefined}],{base:100}),/无效/u);
});
