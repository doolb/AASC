const test=require('node:test'),assert=require('node:assert/strict');
const distance=(a,b)=>Math.hypot(...a.slice(0,3).map((v,i)=>v-b[i]));
const area=f=>{const a=f[1].map((v,i)=>v-f[0][i]),b=f[2].map((v,i)=>v-f[0][i]);return Math.hypot(a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0])/2};
async function prepared(){
  const {sheet}=await import('../web/gami/fold.mjs'),{miAxes}=await import('../web/gami/base-fold.mjs'),{precreaseFold}=await import('../web/gami/held-fold.mjs');
  const item={faces:sheet()};for(const [start,dest] of miAxes(item))precreaseFold(item,[start],dest);return item;
}
test('双三角与双正方全程八面刚性、共享边闭合、材料不变且终点可继续折',async()=>{
  const {baseFaces,finishBase}=await import('../web/gami/base-fold.mjs'),{fold,corners}=await import('../web/gami/fold.mjs');
  for(const type of ['triangle','square']){
    const item=await prepared(),before=JSON.stringify(item),flat=baseFaces(item,{type,amount:0});
    for(let n=0;n<=100;n++){
      const faces=baseFaces(item,{type,amount:n/100});
      assert.ok(Math.abs(faces.reduce((sum,f)=>sum+area(f),0)-4)<1e-10);
      for(let i=0;i<8;i++){
        for(let k=0;k<3;k++)assert.ok(Math.abs(distance(faces[i][k],faces[i][(k+1)%3])-distance(flat[i][k],flat[i][(k+1)%3]))<1e-10);
        const uv=faces[i][2].slice(3),neighbor=faces.find((f,j)=>j!==i&&Math.hypot(f[1][3]-uv[0],f[1][4]-uv[1])<1e-8);
        assert.ok(neighbor,'层序调整后按材料边寻找相邻面');assert.deepEqual(faces[i][2],neighbor[1]);
        assert.deepEqual(faces[i].map(p=>p.slice(3)),flat[i].map(p=>p.slice(3)));
      }
      if(n===100)assert.ok(faces.flat().every(p=>Math.abs(p[2])<1e-10),'收拢终点必须回到真实平面');
    }
    assert.equal(JSON.stringify(item),before);
    item.baseFold={version:1,type,amount:1};finishBase(item);
    assert.equal(corners(item.faces).length,type==='triangle'?3:4,'底形外轮廓必须正确');
    assert.ok(fold(item.faces,[corners(item.faces)[0]],[0,.5],180).length);
  }
});
test('米字资格覆盖四轴，碎段兼容，非法纸形和存档不会触发收拢',async()=>{
  const {sheet}=await import('../web/gami/fold.mjs'),{hasMiCreases,validBaseFold,baseLayout}=await import('../web/gami/base-fold.mjs');
  assert.equal(hasMiCreases({faces:sheet()}),false);
  const item=await prepared();assert.equal(hasMiCreases(item),true);
  const state={version:1,type:'triangle',amount:.45};item.baseFold=state;
  assert.equal(validBaseFold(JSON.parse(JSON.stringify(item))),true);
  for(const patch of [{amount:-.1},{amount:Infinity},{amount:1.1},{type:'bad'},{version:2}])assert.equal(validBaseFold({...item,baseFold:{...state,...patch}}),false);
  assert.equal(validBaseFold({...item,heldFold:{}}),false);
  assert.throws(()=>baseLayout({faces:sheet(-1,-1,2,1)}));
  assert.equal(hasMiCreases({...item,creases:item.creases.filter(([a,b])=>Math.abs(a[0]-b[0])<1e-7)}),false);
});
test('单指与双指从同一投影轨迹求收拢量，支持回拉及精确端点',async()=>{
  const {solveBaseAmount,baseVertices}=await import('../web/gami/base-fold.mjs');
  for(const type of ['triangle','square'])for(const ids of [[4],[4,8]]){
    const project=t=>ids.map(i=>{const p=baseVertices(type,t)[i];return {x:300+p[0]*90+p[2]*20,y:250+p[1]*70-p[2]*45}});
    let previous=0;
    for(const amount of [.1,.3,.7,1,.55,.2,0]){const result=solveBaseAmount(project,project(amount),previous);assert.ok(Math.abs(result-amount)<.0001);previous=result}
  }
});
test('弯曲带按连续折角弯折，零角保持原纸，中间角和负折向不瞬间翻面',async()=>{
  const {fold,sheet}=await import('../web/gami/fold.mjs');
  const source=sheet(),start=[[-1,0]],dest=[1,0];
  for(const degrees of [0,.001,30,90,150,179.999,180,-30,-90,-180]){
    const result=fold(source,start,dest,degrees,.12);
    assert.ok(result.flat().every(p=>p.every(Number.isFinite)));
    const tip=result.flat().find(p=>p[3]===0&&p[4]===0);
    if(degrees===0)assert.deepEqual(tip,source[0][0]);
    if(Math.abs(degrees)===90)assert.ok(Math.abs(tip[2])>.8);
    if(degrees<0)assert.ok(tip[2]<0);
  }
});
test('v2 中间角刷新还原，快捷压平完整合拢，旧档校验不放宽',async()=>{
  const {sheet}=await import('../web/gami/fold.mjs'),{heldFaces,validHeldFold,flattenHeldFold}=await import('../web/gami/held-fold.mjs');
  const h={handVersion:2,starts:[[-1,-1]],dest:[1,1],angle:80,curl:.1,kind:'corner',index:0};
  const item={faces:sheet(),heldFold:h},restored=JSON.parse(JSON.stringify(item));
  assert.equal(validHeldFold(restored),true);assert.deepEqual(heldFaces(restored),heldFaces(item));
  assert.equal(validHeldFold({...item,heldFold:{...h,handVersion:undefined}}),false);
  assert.equal(validHeldFold({...item,heldFold:{...h,angle:181}}),false);
  assert.equal(validHeldFold({...item,heldFold:{...h,foldSign:-1}}),false);
  assert.equal(validHeldFold({...item,heldFold:{...h,pressed:[[.7,.2]]}}),false);
  flattenHeldFold(restored);assert.ok(restored.faces.flat().every(p=>p[2]===0));assert.ok(restored.creases.length);
});
test('抹压仅累计沿线滑动并集，点击/离线不增长，局部保存和收紧连续',async()=>{
  const {sheet}=await import('../web/gami/fold.mjs'),{pressLine,pressSample,strokePress,pressCoverage,pressedShape}=await import('../web/gami/hand-fold.mjs');
  const item={faces:sheet()},h={handVersion:2,starts:[[-1,0]],dest:[1,0],angle:165,curl:.1,kind:'edge',index:0},line=pressLine(item,h);
  assert.equal(pressSample({x:50,y:30},{x:0,y:0},{x:100,y:0},20),null);
  assert.equal(strokePress(h,line,null,.5),h);assert.equal(strokePress(h,line,.5,.5),h);
  const first=strokePress(h,line,0,.4),overlap=strokePress(first,line,.2,.5);
  assert.equal(pressCoverage(overlap,line),.5);assert.equal(pressedShape(item,overlap).curl,.05);
  const restored=JSON.parse(JSON.stringify(overlap)),done=strokePress(restored,line,.5,1);
  assert.equal(pressCoverage(done,line),1);assert.equal(pressedShape(item,done).angle,180);assert.equal(pressedShape(item,done).curl,0);
  assert.equal(h.pressed,undefined);
});
