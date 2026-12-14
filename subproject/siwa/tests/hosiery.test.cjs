const test=require('node:test'),assert=require('node:assert/strict');
const {transition,ankle}=require('../site/www.bilibilitoy.com/toy/tangxintang11/63138007612416-v84983/js/hosiery.js');
test('each height rolls down to the ankle without overshooting and rolls back',()=>{
 for(const start of [1,.76,.72,.64,.39,.29,.2,.18]){
  const down=transition(start,ankle,0,true,900);
  assert.deepEqual(down(800),{height:start,roll:0,done:false});
  let prev=down(900);
  for(let now=916;now<8000;now+=16){
   const state=down(now);
   assert.ok(state.height<=prev.height&&state.roll>=prev.roll);
   prev=state;
  }
  assert.ok(prev.done&&Math.abs(prev.height-ankle)<1e-8&&prev.roll===1);
  const back=transition(ankle,start,1,false,0)(8000);
  assert.ok(back.done&&Math.abs(back.height-start)<1e-8&&back.roll===0);
 }
});
test('reversing mid-roll starts at the same position and cuff volume',()=>{
 const a=transition(.64,ankle,0,true,0)(1680);
 assert.ok(Math.abs(a.height-.4)<1e-6&&a.roll===.5);
 const back=transition(a.height,.64,a.roll,false,1680);
 assert.deepEqual(back(1680),a);
 assert.ok(back(1900).height>a.height);
});
const {direction,landing,heightAt}=require('../site/www.bilibilitoy.com/toy/tangxintang11/63138007612416-v84983/js/hosiery.js');
test('smart drag separates clicks, pulls and vertical cuff gestures',()=>{
 assert.equal(direction(2,3),'wait');
 assert.equal(direction(10,18),'height');
 assert.equal(direction(-3,-9),'height');
 assert.equal(direction(13,5),'pull');
});
test('projected rows interpolate through nonuniform poses and zoom',()=>{
 const rows=[600,515,490,410,283,200,116,81,22];
 assert.equal(heightAt(rows,450,10),.25);
 assert.equal(heightAt(rows.map(v=>2*v-80),820,10),.25);
 assert.equal(heightAt(rows,730,10),0);
 assert.equal(heightAt(rows,8,10),1);
});
test('ankle, presets, intermediate heights and tights have distinct release zones',()=>{
 assert.equal(landing(.17),ankle);
 assert.equal(landing(.18),.18);
 assert.equal(landing(.633),.64);
 assert.equal(landing(.562),.56);
 assert.equal(landing(.78),.76);
 assert.equal(landing(.79),1);
});
test('resistance slows a moving cuff near the knee and preserves reversal',()=>{
 const move=transition(.72,.16,0,true,0,.54);
 const sample=Array.from({length:99},(_,i)=>move(i*40));
 const rate=h=>{
  const i=sample.findIndex(s=>s.height<h);
  return sample[i-1].height-sample[i].height;
 };
 assert.ok(rate(.54)<rate(.4));
 const a=move(1420),back=transition(a.height,.72,a.roll,false,1420,.54);
 assert.deepEqual(back(1420),a);
 assert.ok(back(1800).height>a.height);
});
test('spiral is attached at its outer rim and each turn has positive clearance',()=>{
 const {rollSection}=require('../site/www.bilibilitoy.com/toy/tangxintang11/63138007612416-v84983/js/hosiery.js');
 for(const turns of [1.05,2,3.2]){
  assert.equal(rollSection(0,turns)[0],0);
  for(let j=0;j<=48;j++){
   const t=j/48,[x,y]=rollSection(t,turns);
   assert.ok(x>=0);
   if(t+1/turns>1)continue;
   const [a,b]=rollSection(t+1/turns,turns);
   assert.ok(Math.abs(Math.hypot(x-a,y-b)-.72/turns)<1e-9);
  }
 }
});
