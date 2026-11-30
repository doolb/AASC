const assert=require('node:assert/strict'),E=require('../engine.js')(),T=require('../texture-transfer.js')(E);
const source={vertices:[[0,0,1],[1,0,2],[0,1,1]],faces:[[0,1,2]],sourceUV:{uv:[[0,0],[1,0],[0,1]],indices:[[0,1,2]]}};
const mesh={vertices:[[0,0,0],[1,0,0],[0,1,0]],faces:[[0,1,2]],assemblyReport:{textGeometry:false}},uv=source.sourceUV;
const image={width:16,height:16,data:new Uint8ClampedArray(16*16*4)};for(let y=0;y<16;y++)for(let x=0;x<16;x++)image.data.set([x*16,0,0,255],(y*16+x)*4);
const b=T.bake(source,{mesh,uv},image,{size:16,padding:0,maxDistance:5,normalDetail:0});const red=b.data[(11*16+4)*4];assert.ok(red>=60&&red<=85,'正投影不应沿浮雕斜面漂移，实际红色='+red);console.log('PASS 平板字形正投影采样');
