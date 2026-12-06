import{test}from'node:test';import assert from'node:assert/strict';import{parseNativePosChainReference}from'../native_pos_chain_reference.mjs';import{parseCasePronunciationTrace}from'../case_pronunciation_reference.mjs';
const event=(call,text='word',changes={})=>({call,status:0,flags:90,lex:0,auxiliary:1,caller:0x1ef923,text,scope:'\x01',phones:[2],...changes});
test('原POS入口/出口严格分组并还原候选数组中的零ID',()=>{
 const groups=parseNativePosChainReference([event(23),event(24,'word',{flags:1,lex:3}),event(23,'next'),event(24,'next')]);
 assert.equal(groups.length,2);assert.deepEqual(groups[0].before,[{word:'word',tag:90,kind:0,variants:[0],candidates:[1]}]);assert.equal(groups[0].after[0].tag,1);
 const raw='call=23 status=0 flags=90 lex=0 auxiliary=1 caller=2029859 rules=-1 text=0061 scope=0001 phones=0002 sample=\ncall=24 status=0 flags=1 lex=3 auxiliary=1 caller=2029859 rules=-1 text=0061 scope=0001 phones=0002 sample=\n';
 assert.equal(parseNativePosChainReference(parseCasePronunciationTrace(raw,2))[0].before[0].word,'a');
});
test('缺入口、尾部不全、词序或调用者错位和坏候选均拒绝',()=>{
 for(const events of [[event(24)],[event(23)],[event(23),event(24,'other')],[event(23),event(24,'word',{caller:1})],[event(23,'word',{phones:[0]}),event(24)],[event(23),event(24),event(24)],[event(23,'word',{auxiliary:0}),event(24)]])assert.throws(()=>parseNativePosChainReference(events));
});
