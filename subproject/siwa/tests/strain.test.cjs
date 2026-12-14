const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const dir='../site/www.bilibilitoy.com/toy/tangxintang11/63138007612416-v84983/js/';
global.window=global;require(dir+'three.min.js');
const source=fs.readFileSync(require.resolve(dir+'game.js'),'utf8');
const context={THREE,clamp:(v,a,b)=>Math.min(b,Math.max(a,v))};
vm.runInNewContext(source.slice(source.indexOf('function updateMeshStrain'),source.indexOf('let lastTear=')),context);
function sample(dx,dz,scale=1,surfaceGap){
 const rest=new Float32Array(45),attributes={};
 for(let j=0;j<3;j++)for(let i=0;i<=4;i++)rest.set([i===3?-1:i,j,0],3*(5*j+i));
 for(const name of ['stretch','lift','compression'])attributes[name]={array:new Float32Array(15)};
 attributes.position={array:rest.map((x,i)=>i%3===0?x*scale+dx:i%3===2?dz:x)};
 const leg={U:4,rest,cloth:{geometry:{attributes}}};
 const node={surfaceGap,row:1,index:5,nx:0,ny:0,nz:1,dx,dy:0,dz,skinLift:.01};
 context.updateMeshStrain({leg,nodes:[node],meshLegs:[leg]});
 for(const name of ['stretch','lift'])assert.equal(attributes[name].array[5],attributes[name].array[9]);
 return [attributes.lift.array[5],attributes.stretch.array[5]];
}
test('tangential sliding does not increase lift or open loops',()=>assert.deepEqual(sample(.25,0),[0,0]));
test('rigid lift subtracts skin motion without changing strain',()=>{
 const [gap,strain]=sample(0,.11);
 assert.ok(Math.abs(gap-.10)<1e-6);assert.equal(strain,0);
});
test('in-plane stretch changes strain without lifting cloth',()=>{
 const [gap,strain]=sample(0,0,1.5);
 assert.equal(gap,0);assert.ok(strain>.5);
});
test('posed skin distance overrides the old contact normal, including a zero gap',()=>{
 assert.equal(sample(.1,.2,1,0)[0],0);
 assert.ok(Math.abs(sample(.1,0,1,.08)[0]-.07)<1e-6);
});
