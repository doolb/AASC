const test=require('node:test'),assert=require('node:assert/strict');
const modules=Promise.all(['fold','fold-session','held-fold','crease-graph','paper-topology'].map(name=>import('../web/gami/'+name+'.mjs')));
test('workflow: 连续对折保留材料，展开保痕并可重新折叠',async()=>{
  const [{sheet},{foldScope,sessionFaces,unfoldLast,validFoldHistory},{flattenHeldFold},{joinedMaterial}]=await modules;
  const item={faces:sheet()};
  const fold=(start,dest,uv)=>{
    const scope=foldScope(item,start,dest,uv);
    item.heldFold={starts:[start],dest,scope,angle:180,curl:0,kind:'corner',index:0};
    flattenHeldFold(item);assert(joinedMaterial(item.faces));
    assert.equal(item.faces.reduce((sum,f)=>sum+Math.abs(f.reduce((s,p,i)=>{const q=f[(i+1)%f.length];return s+p[3]*q[4]-p[4]*q[3]},0))/2,0),1);
  };
  fold([-1,-1],[1,1],[0,0]);const first=structuredClone(item.faces);
  fold([1,-1],[-1,1],[1,0]);assert(item.creases.length>1);assert.notDeepEqual(item.faces,first);
  const creases=structuredClone(item.creases);assert(validFoldHistory(item));
  unfoldLast(item);await assertShape(item.faces,first);assert.deepEqual(item.creases,creases);
  unfoldLast(item);await assertShape(item.faces,sheet());assert.deepEqual(item.creases,creases);
  fold([-1,1],[1,-1],[0,1]);assert(validFoldHistory(item));
  assert.throws(()=>sessionFaces(item,{starts:[[-1,0]],dest:[1,0],angle:180,curl:0,scope:[99]}),/失效/);
});
test('workflow: 只折独立纸瓣，不动空间重叠的另一层',async()=>{
  const [{sheet},{foldScope,sessionFaces},,{joinedMaterial}]=await modules;
  // 对折后两层的自由端可以独立折小角；材料连接仍位于原有折轴。
  const {fold}=await import('../web/gami/fold.mjs');
  const item={faces:fold(sheet(),[[-1,0]],[1,0],180)};
  const scope=foldScope(item,[1,1],[.5,.5],[0,1],1);assert.deepEqual(scope,[1]);
  const result=sessionFaces(item,{starts:[[1,1]],dest:[.5,.5],scope,angle:180,curl:0});
  assert.deepEqual(result[0],item.faces[0]);assert(joinedMaterial(result));
});
test('workflow: 非法独立层选择不能撕开共享材料边',async()=>{
  const [{sheet},{sessionFaces},{precreaseFold}]=await modules;
  const item={faces:sheet()};precreaseFold(item,[[-1,0]],[1,0]);
  assert.throws(()=>sessionFaces(item,{starts:[[0,1]],dest:[0,-1],scope:[0],angle:180,curl:0}),/连在一起/);
});
test('workflow: 材料面身份与位置无关，历史与翻面字段严格校验',async()=>{
  const [{sheet},{validFoldHistory},,{faceIdentity}]=await modules;
  const f=sheet()[0];assert.equal(faceIdentity(f),faceIdentity(f.map(p=>[-p[0],p[1],2,...p.slice(3)]).reverse()));
  assert(validFoldHistory({faces:sheet(),flipped:true,foldHistory:[{faces:sheet()}]}));
  assert(!validFoldHistory({foldHistory:[{faces:[[[NaN,0,0,0,0]]]}]}));
  assert(!validFoldHistory({flipped:'yes'}));assert(!validFoldHistory({foldHistory:Array(25).fill({faces:sheet()})}));
});

async function assertShape(actual,expected){
  const [,,,,{pointOnFace}]=await modules;
  for(const p of actual.flat()){
    const source=expected.map(f=>pointOnFace(f,p.slice(3))).find(Boolean);
    assert(source,'恢复形状的每个点都必须属于原材料');
    assert(Math.hypot(...p.slice(0,3).map((v,i)=>v-source[i]))<1e-7);
  }
}
test('workflow: 真实折痕、花瓣折及独立颈尾双翼形成完整纸鹤',async()=>{
  const [{sheet},{foldScope,unfoldLast},{flattenHeldFold},,{pointOnFace}]=await modules;
  const {miAxes,finishBase}=await import('../web/gami/base-fold.mjs');
  const {alignEdges,localCreaseTarget}=await import('../web/gami/edge-alignment.mjs');
  const {petalLayout,petalFaces,finishPetal}=await import('../web/gami/petal-fold.mjs');
  const item={faces:sheet()};
  const point=uv=>item.faces.map(f=>pointOnFace(f,uv)).find(Boolean);
  const press=(start,dest,uv,sign=1,angle=180,inward=false)=>{item.heldFold={starts:[start],dest,scope:foldScope(item,start,dest,uv),angle:angle*sign,curl:0,kind:'corner',index:0,inward};flattenHeldFold(item,angle!==180)};
  for(const [a,b] of miAxes(item)){const uv=[(a[0]+1)/2,(a[1]+1)/2];press(a,b,uv);unfoldLast(item)}
  item.baseFold={version:1,type:'square',amount:1};finishBase(item);
  const h=Math.SQRT1_2*(2-Math.SQRT2);
  const side=(tip,edge,sign)=>{
    const B=point(tip),L=point(edge),uv=tip.map((v,i)=>(v+edge[i])/2),grab=point(uv);
    const aligned=alignEdges(B,L,[B[0],h,0],B,grab);assert(aligned);
    press(aligned.starts[0],aligned.dest,uv,sign);unfoldLast(item);
  };
  side([1,0],[.5,0],1);side([1,0],[1,.5],1);
  press([0,0],[0,2*h],[.5,.5]);
  for(const [tip,sign] of [[[1,0],1],[[0,1],-1]]){
    if(sign<0){side(tip,[0,.5],sign);side(tip,[.5,1],sign)}
    assert(petalLayout(item,tip),'必须从用户已经建立的折痕识别纸袋');
    for(const angle of [0,30,90,150,180,90,0])assert(petalFaces(item,{tip,angle,sign}).flat().every(p=>p.every(Number.isFinite)));
    item.coupledFold={version:1,kind:'petal',tip,sign,angle:180};finishPetal(item);
  }
  assert(item.faces.flat().every(p=>Math.abs(p[2])<1e-7));
  assert(Math.abs(point([1,0])[1]-(2*h-Math.SQRT2))<1e-7);
  assert(Math.abs(point([0,1])[1]-(2*h-Math.SQRT2))<1e-7);
  assert(item.faces.length<80,'鸟基分区预算');
  for(const [tip,corner,sign] of [[[0,0],[.5,.20710678118654757],1],[[1,1],[.7928932188134524,.5],1],[[0,0],[.20710678118654757,.5],-1],[[1,1],[.5,.7928932188134524],-1]]){
    const B=point(tip),P=point(corner),uv=tip.map((v,i)=>(v+corner[i])/2),g=alignEdges(B,P,[0,h],B,point(uv));assert(g);press(g.starts[0],g.dest,uv,sign);
  }
  const neckTarget=[-Math.SQRT1_2,h-Math.SQRT1_2];
  assert.deepEqual(localCreaseTarget(item.faces,point([0,0]),neckTarget,[-.7653668647301753,-.43354550264948144],[0,0]),neckTarget,'旧轴会合并颈尾时必须保留独立新轴');
  for(const [tip,direction] of [[[0,0],-1],[[1,1],1]])press(point(tip),[direction*Math.SQRT1_2,h-Math.SQRT1_2],tip);
  const head=point([0,0]);press(head,[head[0],head[1]+.31],[0,0],1,180,true);
  const wingTarget=[0,Math.SQRT2];
  assert.deepEqual(localCreaseTarget(item.faces,point([1,0]),[0,Math.SQRT2+.15],wingTarget,[1,0]),wingTarget,'翼根应保持单翼作用域，不能误带另一翼');
  for(const [tip,sign] of [[[1,0],1],[[0,1],-1]]){const B=point(tip);press(B,[B[0],2*h-B[1]],tip,sign,65)}
  const {gripModel,materialError}=await import('../web/gami/grip-paper.mjs');
  const model=gripModel(item);assert(item.faces.length<=128);assert(model.vertices.length<=160);assert(model.links.length<=800);assert(materialError(model)<1e-10);
  assert(point([1,0])[2]>.8&&point([0,1])[2]<-.8,'两翼必须分处身体两侧');
  assert(point([0,0])[0]<-.6&&point([1,1])[0]>.6,'颈尾必须能独立抽出');
  const {joinedMaterial}=await import('../web/gami/crease-graph.mjs');assert(joinedMaterial(item.faces));

});

test('workflow: 旧折轴吸附不抢占颈尾新折线，翼根近距离仍可吸附',async()=>{
  const {alignCrease}=await import('../web/gami/edge-alignment.mjs');
  const start=[0,Math.SQRT2],target=[-Math.SQRT1_2,Math.SQRT2-1-Math.SQRT1_2];
  const wrong=[-.7653668647301753,-.43354550264948144],mid=start.map((n,i)=>(n+wrong[i])/2),n=start.map((v,i)=>v-wrong[i]);
  const edge={crease:true,face:3,points:[[mid[0]-n[1]/4,mid[1]+n[0]/4],[mid[0]+n[1]/4,mid[1]-n[0]/4]]};
  assert.equal(alignCrease(start,target,[edge],3),null,'邻近但不同的旧轴不能带动另一细尖');
  const h=Math.SQRT2-1,wing=[0,2*h-Math.SQRT2],root={crease:true,face:7,points:[[-.4,h],[.4,h]]};
  const aligned=alignCrease(wing,[.008,Math.SQRT2+.01],[root],7);assert(aligned);assert(Math.hypot(aligned[0],aligned[1]-Math.SQRT2)<1e-8);
  assert.equal(alignCrease(wing,[0,Math.SQRT2],[root],8),null,'不得吸到别的纸层');
});
