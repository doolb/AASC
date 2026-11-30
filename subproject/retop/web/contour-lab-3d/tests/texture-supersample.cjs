const assert=require('node:assert/strict'),E=require('../engine.js')(),T=require('../texture-transfer.js')(E);
const mesh={vertices:[[0,0,0],[1,0,0],[0,1,0]],faces:[[0,1,2]],sourceUV:{uv:[[0,0],[1,0],[0,1]],indices:[[0,1,2]]}};
const image={width:1,height:1,data:new Uint8ClampedArray([30,160,80,255])};
const r=T.bake(mesh,{mesh,uv:mesh.sourceUV},image,{size:16,padding:2,supersample:2});
assert.equal(r.report.supersample,2);assert.equal(r.width,16);assert.equal(r.report.coverage,1);
for(let i=0;i<r.data.length;i+=4)if(r.data[i+3])assert.deepEqual([...r.data.slice(i,i+4)],[30,160,80,255]);
assert.throws(()=>T.bake(mesh,{mesh,uv:mesh.sourceUV},image,{size:16,supersample:3}),/采样/);
console.log('PASS 抗锯齿采样、覆盖率、边缘颜色不混入空白');
