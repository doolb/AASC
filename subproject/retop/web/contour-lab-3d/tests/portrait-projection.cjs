const assert=require('node:assert/strict'),E=require('../engine.js')(),T=require('../texture-transfer.js')(E);
const source={vertices:[[0,0,1],[1,0,2],[0,1,1]],faces:[[0,1,2]],sourceUV:{uv:[[0,0],[1,0],[0,1]],indices:[[0,1,2]]}};
const mesh={vertices:[[0,0,0],[1,0,0],[0,1,0]],faces:[[0,1,2]],headSideShading:{frame:{origin:[.5,.5,0],width:4,axes:[[1,0,0],[0,1,0],[0,0,1]]}}},uv=source.sourceUV;
const image={width:16,height:16,data:new Uint8ClampedArray(16*16*4)};for(let y=0;y<16;y++)for(let x=0;x<16;x++)image.data.set([x*16,0,0,255],(y*16+x)*4);
const opts={size:16,padding:0,maxDistance:5,normalDetail:0},raw=T.bake(source,{mesh,uv},image,opts),fixed=T.bake(source,{mesh,uv},image,{...opts,portraitProjection:true});
const k=(11*16+4)*4;assert.ok(fixed.data[k]>=60&&fixed.data[k]<=85,'前脸投影偏移 '+fixed.data[k]);assert.ok(raw.data[k]>fixed.data[k]+20);console.log('PASS 面部方向投影及默认最近点兼容');

// 头部旋转后仍沿自身前向投影，不假定世界Z轴。
const rotate=p=>[p[2],p[1],-p[0]],rotSource={...source,vertices:source.vertices.map(rotate)},rotMesh={...mesh,vertices:mesh.vertices.map(rotate),headSideShading:{frame:{...mesh.headSideShading.frame,origin:rotate(mesh.headSideShading.frame.origin),axes:mesh.headSideShading.frame.axes.map(rotate)}}};
const rotated=T.bake(rotSource,{mesh:rotMesh,uv},image,{...opts,portraitProjection:true});assert.equal(rotated.data[k],fixed.data[k]);console.log('PASS 面部坐标旋转不变');

const refined=T.refineFrontColor(source,{mesh,uv:{...uv,parts:[{group:'torso-front',faces:[0]}]}},image,raw,{maxDistance:5});assert.ok(refined.data[k]>=60&&refined.data[k]<=85);assert.ok(refined.frontRefinement.changed>0);assert.equal(raw.data[k],120,'原烘焙像素保持只读');console.log('PASS 躯干局部复投影与原像素只读');
