const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
function create(){const context={window:{},Float32Array,Uint8ClampedArray,Math,performance:{now:()=>0},document:{createElement(){return {getContext(){return {createImageData(w,h){return {data:new Uint8ClampedArray(w*h*4)}},putImageData(){}}}}}},THREE:{CanvasTexture:class{},Color:class{set(){}},RepeatWrapping:1,LinearFilter:1}};vm.runInNewContext(fs.readFileSync('site/www.bilibilitoy.com/toy/tangxintang11/63138007612416-v84983/js/liquid.js','utf8'),context);const f=context.window.FabricLiquid;f.uniforms();return f;}
test('liquid conserves injected mass across flow, absorption and evaporation',()=>{const f=create();f.splash(0,.5,.5);for(let t=100;t<4000;t+=100)f.step(t);const s=f.stats();assert.ok(s.soaked>0);assert.ok(s.surface>0);assert.ok(Math.abs(s.injected-s.surface-s.soaked-s.runoff-s.evaporated)<.001);});
test('changing splash radius preserves volume, including the UV seam',()=>{const f=create();f.config.radius=4;f.splash(0,.001,.5);const a=f.stats().injected;f.clear();f.config.radius=60;f.splash(0,.999,.5);const s=f.stats();assert.ok(Math.abs(a-s.surface)<.001);});
test('stay wet prevents evaporation and clear removes all water',()=>{const f=create();f.config.stayWet=true;f.splash(0,.5,.02);for(let t=100;t<4000;t+=100)f.step(t);assert.equal(f.stats().evaporated,0);f.clear();for(const n of Object.values(f.stats()))assert.equal(n,0);});
test('greater viscosity slows absorption',()=>{const wet=[];for(const viscosity of [1,8]){const f=create();f.config.viscosity=viscosity;f.config.stayWet=true;f.splash(0,.5,.5);for(let t=100;t<2000;t+=100)f.step(t);wet.push(f.stats().soaked);}assert.ok(wet[0]>wet[1]);});
test('foam and slime stay on the surface longer than water',()=>{
 const runoff=[];
 for(const kind of ['foam','slime','surface']){
  const f=create();f.config.stayWet=true;f.splash(0,.5,.035,kind);
  for(let t=100;t<=500;t+=100)f.step(t);
  const s=f.stats();runoff.push(s.runoff);
  assert.ok(Math.abs(s.injected-s.surface-s.soaked-s.runoff)<.001);
 }
 assert.ok(runoff[0]<runoff[1]&&runoff[1]<runoff[2]);
});
test('dryer removes a mixed deposit even when passive drying is disabled',()=>{
 const f=create();f.config.stayWet=true;
 for(const kind of ['surface','foam','slime'])f.splash(0,.5,.5,kind);
 f.splash(0,.5,.5,'dry');
 const s=f.stats();assert.equal(s.injected,270);assert.ok(s.surface<.001);
 assert.ok(Math.abs(s.evaporated-s.injected)<.001);
});
test('absorption transfers mass to a second layer',()=>{
 const f=create();for(let i=1;i<5;i++)f.uniforms();
 f.config.stayWet=true;f.splash(0,.5,.5,'surface',20);
 for(let t=100;t<=800;t+=100)f.step(t);
 assert.ok(f.wetness(3,4,2,2)>0);
 const s=f.stats();assert.ok(Math.abs(s.injected-s.surface-s.soaked-s.runoff)<.002);
});
test('hem runoff splits between the stocking opening and skin',()=>{
 const f=create();f.uniforms();f.addSkirt();f.uniforms();f.uniforms();
 f.config.radius=4;f.config.stayWet=true;f.config.absorption=0;
 f.splash(2,.25,.001);f.step(100);
 const s=f.stats();
 assert.equal(s.runoff,0);
 assert.ok(f.wetness(1,97*97+73,96,144)>0);
 assert.ok(f.wetness(4,97*97+73,96,144)>0);
 assert.ok(Math.abs(s.injected-s.surface)<.001);
});
test('runoff enters a shorter stocking at its visible cuff only when worn',()=>{
 for(const worn of [true,false]){
  const f=create();f.uniforms();f.addSkirt();f.uniforms();f.uniforms();
  Object.assign(f.config,{radius:4,stayWet:true,absorption:0,cuffV:.5,worn});
  f.splash(3,.5,.511);
  f.step(100);
  const s=f.stats();
  assert.equal(f.wetness(0,71*97+48,96,144)>0,worn);
  assert.ok(f.wetness(3,71*97+48,96,144)>0);
  assert.ok(Math.abs(s.injected-s.surface)<.001);
 }
});
