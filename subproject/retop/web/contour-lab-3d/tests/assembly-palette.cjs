const assert=require('node:assert/strict'),E=require('../engine.js')(),T=require('../texture-transfer.js')(E);
const source={vertices:[[0,0,0],[1,0,0],[0,1,0]],faces:[[0,1,2]],sourceUV:{uv:[[0,0],[1,0],[0,1]],indices:[[0,1,2]]}},mesh={...source,assemblyReport:{palette:[158,190,166],parts:[{faceStart:0,faceEnd:1,colorMode:'jade'}]}};
const data=new Uint8ClampedArray(16*16*4);for(let i=3;i<data.length;i+=4)data[i]=255;
const t=T.bake(source,{mesh,uv:source.sourceUV},{width:16,height:16,data},{size:16,padding:0,normalDetail:0});assert.ok(t.report.paintedPixels>0);assert.equal(t.report.sourceSampledPixels,0);assert.ok(t.data[(11*16+4)*4]>100,'新饰件不能继承黑色旧阴影');console.log('PASS 饰件配色与原色采样统计分离');
