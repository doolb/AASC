'use strict';
// The game, the swatches and the light's coverage pass all sample the same textile tiles.
function createTextiles(renderer){
 function tile(size){
  const canvas=document.createElement('canvas');canvas.width=canvas.height=size;
  return canvas.getContext('2d');
 }
 function texture(ctx){
  const map=new THREE.CanvasTexture(ctx.canvas);
  map.wrapS=map.wrapT=THREE.RepeatWrapping;
  map.anisotropy=Math.min(8,renderer.capabilities.getMaxAnisotropy());
  return map;
 }
 function stroke(ctx,path,color,width){
  ctx.strokeStyle=color;ctx.lineWidth=width;ctx.stroke(path);
 }
 function net(ctx,size,step,width,coarse){
  for(const slope of [-1,1]){
   const lines=new Path2D();
   for(let k=-size*2;k<=size*2;k+=step){
    lines.moveTo(k,0);lines.lineTo(k+slope*size,size);
   }
   stroke(ctx,lines,coarse?'#b6b6b6':'#6b6b6b',width);
   stroke(ctx,lines,coarse?'#ffffff':'#a1a1a1',width*.45);
  }
 }
 function fishnet(){
  const ctx=tile(256);ctx.fillStyle='#000';ctx.fillRect(0,0,256,256);
  net(ctx,256,256,18,true);
  // Locked junctions and twisted pairs keep each opening legible at high zoom.
  for(const [x,y] of [[0,0],[256,0],[128,128],[0,256],[256,256]]){
   ctx.fillStyle='#e8e8e8';ctx.beginPath();ctx.ellipse(x,y,10,16,-.26,0,Math.PI*2);ctx.fill();
  }
  return texture(ctx);
 }
 function lace(){
  const ctx=tile(512);ctx.fillStyle='#040404';ctx.fillRect(0,0,512,512);
  net(ctx,512,32,1.65,false);ctx.lineCap='round';ctx.lineJoin='round';
  function leaf(x,y,rotation,scale){
   ctx.save();ctx.translate(x,y);ctx.rotate(rotation);ctx.scale(scale,scale);
   const p=new Path2D('M0 0 C-21 -9 -23 -34 -8 -69 C12 -48 19 -19 0 0Z');
   ctx.fillStyle='#a2a2a2';ctx.fill(p);stroke(ctx,p,'#e8e8e8',3.2);
   stroke(ctx,new Path2D('M0 -2 Q0 -36 -8 -65'),'#ededed',2.5);
   for(let i=1;i<=6;i++){
    const y=-7*i,w=Math.sin(Math.PI*(i+.3)/8)*11;
    stroke(ctx,new Path2D('M'+(-w-2)+' '+(y-10)+' L-2 '+y+' L'+(w-2)+' '+(y-10)),'#d3d3d3',1.8);
   }
   ctx.restore();
  }
  function blossom(x,y,scale,turn){
   ctx.save();ctx.translate(x,y);ctx.rotate(turn);ctx.scale(scale,scale);
   for(let i=0;i<5;i++){
    ctx.rotate(2*Math.PI/5);
    const p=new Path2D('M-4 -6 C-19 -13 -26 -28 -16 -39 C-10 -45 -3 -44 0 -40 C8 -47 19 -43 21 -33 C23 -22 11 -12 4 -6 Q0 -12 -4 -6Z');
    ctx.fillStyle='#999';ctx.fill(p);stroke(ctx,p,'#f4f4f4',4.1);
    for(let j=-2;j<=2;j++){
     const t=j*3.1;
     stroke(ctx,new Path2D('M'+t+' -13 Q'+(t*2.2)+' -24 '+(t*2.25)+' -34'),'#d8d8d8',1.8);
    }
   }
   ctx.fillStyle='#f1f1f1';ctx.beginPath();ctx.arc(0,0,7,0,Math.PI*2);ctx.fill();ctx.restore();
  }
  // Offset sprays interlock across every tile edge. The two repeats have different blossoms.
  for(let row=-1;row<=1;row++)for(let col=-1;col<=1;col++){
   ctx.save();ctx.translate(col*512,row*512);
   for(let strand=0;strand<2;strand++){
    ctx.save();ctx.translate(strand*256,strand*256);
    // One periodic 512-high centreline (including tangent at both joins).
    const vine=new Path2D('M104 0 C38 80 48 158 120 230 S174 430 104 512');
    stroke(ctx,vine,'#b3b3b3',6);stroke(ctx,vine,'#f1f1f1',2.4);
    const branch=new Path2D('M71 125 Q106 103 130 84 M131 245 Q95 235 76 209 M147 394 Q181 380 200 349');
    stroke(ctx,branch,'#d5d5d5',4);
    leaf(75,135,-.80,.79);leaf(112,101,.80,.86);
    leaf(134,250,.92,.75);leaf(146,386,-.76,.84);
    leaf(184,367,.52,.65);
    blossom(137,79,strand?.75:.90,.34);blossom(73,204,.57,-.12);blossom(201,344,.64,.63);
    ctx.restore();
   }
   ctx.restore();
  }
  return texture(ctx);
 }
 function tartan(colors){
  // A symmetrical warp sett is crossed by the same weft, in a two-over/two-under twill.
  const ctx=tile(256),pixels=ctx.createImageData(256,256);
  const half=[[31,0],[10,1],[4,0],[3,3],[5,1],[2,2],[6,1],[9,0],[50,2],[3,3],[5,2]];
  const warp=half.flatMap(([count,dye])=>Array(count).fill(colors[dye]));
  const sett=warp.concat(warp.slice().reverse());
  for(let y=0;y<256;y++)for(let x=0;x<256;x++){
   const over=((x+y)&7)<4?.71:.29,a=sett[x],b=sett[y],i=4*(y*256+x);
   const nap=((x&1)-(y&1))*.9;
   for(let c=0;c<3;c++)pixels.data[i+c]=a[c]*over+b[c]*(1-over)+nap;
   pixels.data[i+3]=255;
  }
  ctx.putImageData(pixels,0,0);return texture(ctx);
 }
 // A tile measured in fabric space. RGB encodes yarn tone, pile height
 // and raised fibre tips. All three channels share the same mip chain.
 function brushedWool(){
  const size=256,ctx=tile(size),ground=ctx.createImageData(size,size);
  const tau=Math.PI*2;
  let seed=13259;
  function random(){seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296;}
  for(let y=0;y<size;y++)for(let x=0;x<size;x++){
   const u=x/size,v=y/size,i=(y*size+x)*4;
   const warp=64*u+.13*Math.sin(tau*(4*v+2*u)),weft=64*v+.15*Math.sin(tau*(3*u-v));
   const over=((Math.floor(warp)+Math.floor(weft))&3)<2;
   const crown=-Math.cos(tau*(over?warp:weft)),mottle=Math.sin(tau*(3*u-2*v)+Math.sin(tau*4*v));
   ground.data[i]=105+12*crown+6*mottle+13*random();
   ground.data[i+1]=93+21*crown;ground.data[i+3]=255;
  }
  ctx.putImageData(ground,0,0);ctx.lineCap='round';
  for(let n=0;n<3200;n++){
   const x=random()*size,y=random()*size;
   const swirl=.45*Math.sin(tau*(2*x+y)/size)+.35*Math.sin(tau*(x-3*y)/size);
   const angle=-1.12+swirl+(random()-.5)*2.4;
   const proud=n>=2950,length=1.5+random()**2*(proud?12:8);
   const dx=Math.cos(angle)*length,dy=Math.sin(angle)*length,bend=(random()-.5)*.70;
   const value=Math.round(49+158*random()),height=Math.round(112+117*random());
   ctx.strokeStyle='rgb('+value+','+height+','+(proud?Math.round(145+110*random()):0)+')';
   ctx.lineWidth=.55+random()*(proud?1.05:1.40);
   // Duplicate only fibres crossing a tile boundary, including their curved tips.
   const xs=[0],ys=[0],margin=length+2;
   if(x<margin)xs.push(size);else if(x>size-margin)xs.push(-size);
   if(y<margin)ys.push(size);else if(y>size-margin)ys.push(-size);
   ctx.beginPath();
   for(const ox of xs)for(const oy of ys){
    const a=x+ox,b=y+oy;ctx.moveTo(a,b);
    ctx.quadraticCurveTo(a+dx*.55-dy*bend,b+dy*.55+dx*bend,a+dx,b+dy);
   }
   ctx.stroke();
  }
  return texture(ctx);
 }
 function polkaDot(){
  const ctx=tile(256);ctx.fillStyle='#242424';ctx.fillRect(0,0,256,256);
  net(ctx,256,16,0.9,false);
  const pts=[[64,64],[192,192],[192,64],[64,192]];
  for(const [x,y] of pts){
   const g=ctx.createRadialGradient(x,y,4,x,y,22);
   g.addColorStop(0,'#ffffff');g.addColorStop(.72,'#ececec');g.addColorStop(1,'rgba(220,220,220,0)');
   ctx.fillStyle=g;ctx.beginPath();ctx.arc(x,y,22,0,Math.PI*2);ctx.fill();
  }
  return texture(ctx);
 }
 function wideFishnet(){
  const ctx=tile(256);ctx.fillStyle='#000';ctx.fillRect(0,0,256,256);
  net(ctx,256,256,24,true);
  for(const [x,y] of [[0,0],[256,0],[128,128],[0,256],[256,256]]){
   ctx.fillStyle='#f0f0f0';ctx.beginPath();ctx.ellipse(x,y,13,20,-.24,0,Math.PI*2);ctx.fill();
  }
  return texture(ctx);
 }
 function verticalStripe(){
  const ctx=tile(256);ctx.fillStyle='#222';ctx.fillRect(0,0,256,256);
  for(let x=0;x<256;x+=32){
   const g=ctx.createLinearGradient(x,0,x+16,0);
   g.addColorStop(0,'#2a2a2a');g.addColorStop(.3,'#d8d8d8');g.addColorStop(.5,'#ffffff');g.addColorStop(.7,'#d8d8d8');g.addColorStop(1,'#2a2a2a');
   ctx.fillStyle=g;ctx.fillRect(x,0,16,256);
  }
  return texture(ctx);
 }
 function denim(baseRgb,washRgb){
  const ctx=tile(256),img=ctx.createImageData(256,256);
  let seed=7919;
  const rnd=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296;};
  for(let y=0;y<256;y++)for(let x=0;x<256;x++){
   const i=(y*256+x)*4;
   // Diagonal 3/1 denim twill weave + subtle vintage stone-wash slubbing
   const diag=((x+y)&3)===0?1:0;
   const warpSlub=Math.sin(x*.35+Math.sin(y*.08)*2)*.06;
   const weftSlub=Math.sin(y*.45+Math.cos(x*.06)*1.5)*.05;
   const wash=.22+.18*Math.sin(x/256*Math.PI*2)*Math.cos(y/256*Math.PI*2)+diag*.28+warpSlub+weftSlub+(rnd()-.5)*.08;
   const t=clamp(wash,0,1);
   for(let c=0;c<3;c++)img.data[i+c]=clamp(baseRgb[c]+(washRgb[c]-baseRgb[c])*t,0,255);
   img.data[i+3]=255;
  }
  ctx.putImageData(img,0,0);
  return texture(ctx);
 }
 const lazyCache={};
 function cached(key,fn){return ()=>{if(!lazyCache[key])lazyCache[key]=fn();return lazyCache[key];};}
 const blankCtx=tile(4);blankCtx.fillStyle='#888';blankCtx.fillRect(0,0,4,4);
 const placeholderTex=texture(blankCtx);
 const getFineNet=cached('fineNet',fishnet),getWideNet=cached('wideNet',wideFishnet),getDot=cached('dot',polkaDot),getStripe=cached('stripe',verticalStripe),getLace=cached('lace',lace);
 return {
  placeholderTex,
  brushedWool:brushedWool(),
  ensureMap(style){if(!style.map&&style.makeMap)style.map=style.makeMap();return style.map||null;},
  stockings:[
   {name:'经典透肉黑丝',ivory:0,dye:[.092,.091,.098],gloss:1.0,swatchRgb:[46,46,54]},
   {name:'纯欲奶白丝',ivory:1,dye:[.94,.925,.891],gloss:.48,swatchRgb:[238,231,214]},
   {name:'自然光腿肉丝',ivory:1,dye:[.78,.63,.55],gloss:.60,swatchRgb:[206,168,148]},
   {name:'日系油亮黑丝',ivory:0,dye:[.075,.076,.088],gloss:2.05,swatchRgb:[34,35,44]},
   {name:'蜜桃油亮焦糖',ivory:0,dye:[.44,.25,.17],gloss:1.95,swatchRgb:[162,106,76]},
   {name:'深灰冷雾丝袜',ivory:0,dye:[.27,.29,.33],gloss:.65,swatchRgb:[96,101,112]},
   {name:'勃艮第酒红丝',ivory:0,dye:[.34,.062,.105],gloss:.95,swatchRgb:[118,32,46]},
   {name:'暗夜宝蓝丝袜',ivory:0,dye:[.085,.13,.29],gloss:1.05,swatchRgb:[36,52,104]},
   {name:'落日烟熏紫丝',ivory:0,dye:[.31,.21,.35],gloss:.82,swatchRgb:[112,82,126]},
   {name:'美拉德可可棕',ivory:0,dye:[.24,.15,.11],gloss:.88,swatchRgb:[92,62,48]},
   {name:'纯黑细网渔网',ivory:0,dye:[.080,.076,.085],gloss:.74,makeMap:getFineNet,repeat:[38,52],swatchRepeat:[10,3.8],swatchRgb:[33,32,38]},
   {name:'朋克大网渔网',ivory:0,dye:[.075,.072,.082],gloss:.82,makeMap:getWideNet,repeat:[15,22],swatchRepeat:[4.2,1.6],swatchRgb:[28,27,33]},
   {name:'法式植绒波点',ivory:0,dye:[.082,.079,.089],gloss:.85,makeMap:getDot,repeat:[18,28],swatchRepeat:[4.4,1.7],swatchRgb:[32,31,37]},
   {name:'显瘦竖条纹黑',ivory:0,dye:[.085,.084,.095],gloss:.92,makeMap:getStripe,repeat:[22,12],swatchRepeat:[5.5,1.2],swatchRgb:[36,36,44]},
   {name:'暗黑哥特蕾丝',ivory:0,dye:[.085,.082,.092],gloss:.76,makeMap:getLace,repeat:[5,10],swatchRepeat:[1.2,.52],swatchRgb:[34,33,40]},
   {name:'纯白洛丽塔蕾丝',ivory:1,dye:[.942,.925,.902],gloss:.38,makeMap:getLace,repeat:[5,10],swatchRepeat:[1.2,.52],swatchRgb:[252,249,242]}
  ],
  skirts:[
   {name:'JK 墨黑双白线',short:'墨黑双线',mode:0,solid:[.163,.170,.189],ribbon:[.75,.735,.70],hasRibbon:1,sheen:0,swatchRgb:[43,47,56],ribbonRgb:[192,190,182]},
   {name:'JK 藏青双白线',short:'藏青水手',mode:0,solid:[.095,.140,.240],ribbon:[.84,.85,.83],hasRibbon:1,sheen:0,swatchRgb:[34,48,78],ribbonRgb:[215,218,212]},
   {name:'暗红金线水手裙',short:'暗红金线',mode:0,solid:[.28,.075,.105],ribbon:[.82,.69,.44],hasRibbon:1,sheen:0,swatchRgb:[88,28,38],ribbonRgb:[212,182,118]},
   {name:'纯黑基础百褶裙',short:'纯黑百褶',mode:0,solid:[.12,.125,.14],ribbon:[.12,.125,.14],hasRibbon:0,sheen:0,swatchRgb:[34,36,42]},
   {name:'纯白百褶网球裙',short:'纯白网球',mode:0,solid:[.854,.849,.831],ribbon:[.854,.849,.831],hasRibbon:0,sheen:0,swatchRgb:[236,234,228]},
   {name:'甜酷暗黑皮裙',short:'暗黑皮裙',mode:0,solid:[.072,.075,.086],ribbon:[.072,.075,.086],hasRibbon:0,sheen:1,swatchRgb:[26,28,34]},
   {name:'酒红漆皮百褶裙',short:'酒红皮裙',mode:0,solid:[.26,.055,.082],ribbon:[.26,.055,.082],hasRibbon:0,sheen:1,swatchRgb:[84,22,32]},
   {name:'复古水洗牛仔裙',short:'水洗牛仔',mode:1,makeMap:cached('denimB',()=>denim([58,86,126],[142,166,196])),sheen:0},
   {name:'烟灰黑牛百褶裙',short:'黑灰牛仔',mode:1,makeMap:cached('denimG',()=>denim([44,47,54],[106,110,120])),sheen:0},
   {name:'经典灰蓝格纹裙',short:'灰蓝格纹',mode:1,makeMap:cached('t1',()=>tartan([[117,137,154],[54,74,96],[85,103,125],[205,206,190]])),sheen:0},
   {name:'英伦红黑格纹裙',short:'红黑格纹',mode:1,makeMap:cached('t2',()=>tartan([[147,48,53],[71,42,50],[40,38,47],[193,141,116]])),sheen:0},
   {name:'森系抹茶绿格纹',short:'抹茶格纹',mode:1,makeMap:cached('t3',()=>tartan([[58,92,66],[28,48,38],[96,118,86],[214,205,172]])),sheen:0},
   {name:'温柔燕麦奶茶格',short:'燕麦格纹',mode:1,makeMap:cached('t4',()=>tartan([[188,166,138],[116,88,64],[154,130,104],[228,220,204]])),sheen:0},
   {name:'甜美樱花粉格纹',short:'樱花粉格',mode:1,makeMap:cached('t5',()=>tartan([[222,172,184],[142,118,128],[242,226,230],[96,86,98]])),sheen:0}
  ]
 };
}
