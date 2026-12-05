import test from 'node:test';import assert from 'node:assert/strict';import {parseCompoundCandidate} from '../compound_candidate_reference.mjs';
test('复合词候选追踪校验模式、缓存和片段编码',()=>{
  const raw='status=1 mode=2 before=0,0,0 after=1,0,3 threshold=3ff0000000000000 score=0000000000000000 text=00610062\n';assert.deepEqual(parseCompoundCandidate(raw),{status:1,mode:2,before:[0,0,0],after:[1,0,3],threshold:1,score:0,text:'ab'});
  assert.equal(parseCompoundCandidate('status=1 mode=0 before=0,0,0 after=0,0,2 threshold=3ff0000000000000 score=0000000000000000 text=-\n').text,'');
  const withProvider=raw.replace(' text=', ' language=1033 maximum=127 provider=123,456 text=');assert.deepEqual(parseCompoundCandidate(withProvider).provider,[123,456]);
  assert.throws(()=>parseCompoundCandidate(withProvider.replace('provider=123,456','provider=0,456')));
  const withChains=withProvider.replace(' text=',' scopes=111-222,333-444 providers=- text=');assert.deepEqual(parseCompoundCandidate(withChains).scopes,[[111,222],[333,444]]);assert.deepEqual(parseCompoundCandidate(withChains).providers,[]);assert.throws(()=>parseCompoundCandidate(withChains.replace('111-222','0-222')));
  const withLookups=withChains.replace(' text=',' lookups=0:-2147188713:0061,1:0:00620063 text=');assert.deepEqual(parseCompoundCandidate(withLookups).lookups,[{method:0,status:-2147188713,text:'a'},{method:1,status:0,text:'bc'}]);assert.throws(()=>parseCompoundCandidate(withLookups.replace('00620063','00620000')));
  assert.deepEqual(parseCompoundCandidate(withLookups.replace('1:0:00620063','2:0:00620063')).lookups[1],{method:2,status:0,text:'bc'});
  assert.deepEqual(parseCompoundCandidate(withLookups.replace('1:0:00620063','2:0:00620063@123-0-1033')).lookups[1],{method:2,status:0,text:'bc',inner:123,filter:0,language:1033});
  assert.throws(()=>parseCompoundCandidate(withLookups.replace('1:0:00620063','2:0:00620063@0-0-1033')));
  assert.deepEqual(parseCompoundCandidate(withLookups.replace('1:0:00620063','3:0:00620063@16384-0-1033')).lookups[1],{method:3,status:0,text:'bc',flags:16384,filter:0,language:1033});
  assert.equal(parseCompoundCandidate(withLookups.replace('1:0:00620063','2:0:00620063@123-0-1033-456')).lookups[1].select,456);
  assert.deepEqual(parseCompoundCandidate(withLookups.replace('1:0:00620063','4:1:00620063@3-123-456-3fe0000000000000')).lookups[1],{method:4,status:1,text:'bc',rules:3,classifier:[123,456],ratio:0.5});
  const events = (count) => withLookups.replace(/lookups=[^ ]+/u, 'lookups=' + Array(count).fill('11:0:0001').join(','));
  assert.equal(parseCompoundCandidate(events(64)).lookups.length, 64);
  assert.throws(()=>parseCompoundCandidate(events(65)));
  for(const bad of [raw.slice(0,-1),raw.replace('mode=2','mode=3'),raw.replace('00610062','00610000'),raw.replace('after=1','after=4294967296')])assert.throws(()=>parseCompoundCandidate(bad));
});
