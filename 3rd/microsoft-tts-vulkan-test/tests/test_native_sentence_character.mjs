import {test} from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';
import {nativeSentenceCharacter as cls,isNativeSentenceSymbol as symbol,isNativeSentenceDelimiter as delimiter} from '../native_sentence_character.mjs';
import {buildSentenceUnicode} from '../build_sentence_unicode.mjs';
test('原句子字符类按旧标准保留标题字双重大小写和历史字母范围',()=>{
 for(const [code,expected]of [[65,17],[97,18],[48,4],[32,8],[0x220,0],[0x222,17],[0x1c5,19],[0x1885,16],[0x200b,8],[0x205f,0],[0x4e00,16],[0x9fa5,16],[0x9fa6,0],[0xff21,17],[0xff41,18],[0xff10,4],[0xd800,0]])assert.equal(cls(code),expected);
});
test('低256短表与原完整Unicode位职责不同，泰文附加字母和分数数字保留',()=>{
 assert.equal(cls(0xb2),4);assert.equal(cls(0xbc),4);assert.equal(cls(0xaa),0);assert.equal(cls(0x85),0);
 assert.equal(cls(0xe46)&16,16);assert.equal(cls(0xe48)&16,16);assert.equal(cls(0xe4d)&16,16);assert.equal(cls(0x3005)&16,0);
 assert.equal(cls(0x2070)&4,0);assert.equal(cls(0x1369)&4,4);
 for(const value of [-1,65536,1.5,null,'65'])assert.throws(()=>cls(value));
});
test('固定符号和词内分隔符按原职能区分，不把点号当普通分隔符',()=>{
 assert.equal(symbol(0x23),true);assert.equal(symbol(0x24),false);assert.equal(delimiter(0x24),true);
 assert.equal(symbol(0xa7),true);assert.equal(delimiter(0x3002),true);assert.equal(delimiter(0x2e),false);assert.equal(delimiter(0x2011),false);assert.equal(delimiter(0x2212),true);
 assert.throws(()=>symbol(NaN));assert.throws(()=>delimiter(65536));
});
test('公开属性记录含固定版本、来源和有序范围，生成器拒绝错误版本数据',()=>{
 const data=JSON.parse(fs.readFileSync(new URL('../data/unicode-3-sentence-properties.json',import.meta.url),'utf8'));
 assert.equal(data.version,'3.0.0');assert.equal(data.sources.length,2);assert.ok(data.sources.every(source=>source.url.startsWith('https://www.unicode.org/Public/3.0-Update/')&&/^[a-f0-9]{64}$/u.test(source.sha256)));
 assert.throws(()=>buildSentenceUnicode(Buffer.from('新版本'),Buffer.alloc(0)));
});
