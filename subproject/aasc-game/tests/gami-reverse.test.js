const test=require('node:test'),assert=require('node:assert/strict');
const modules=Promise.all(['fold','fold-session','held-fold','reverse-fold','crease-graph','paper-topology'].map(n=>import('../web/gami/'+n+'.mjs')));
async function start(){
  const [{sheet,fold},{foldScope},,r]=await modules;
  const item={faces:fold(sheet(),[[-1,0]],[1,0],180)};
  const h={starts:[[0,1]],dest:[.8,.2],scope:foldScope(item,[0,1],[.8,.2],[.5,1]),angle:180,handVersion:2,foldSign:1,kind:'corner',index:0,curl:0,inward:true};
  h.reverseModel=r.createReverseModel(item,h);item.heldFold=h;return item;
}
test('reverse: 双面打开、反折和回拖全程等距且材料接合',async()=>{
  const [,,,,{joinedMaterial}]=await modules;const {reverseFaces}= (await modules)[3],item=await start(),m=item.heldFold.reverseModel;
  for(const progress of [0,.001,.1,.25,.49,.5,.51,.75,.99,1,.75,.25,0]){
    const faces=reverseFaces(m,progress);assert(joinedMaterial(faces));
    for(const face of faces)for(const a of face)for(const b of face)assert(Math.abs(Math.hypot(...a.slice(0,3).map((v,i)=>v-b[i]))-2*Math.hypot(a[3]-b[3],a[4]-b[4]))<1e-6);
  }
  assert.deepEqual(m.operations[0].order,[0,2,3,1],'反折纸尖必须夹在两侧固定纸层之间');
  const open=reverseFaces(m,.25).flat();assert(open.some(p=>p[2]>.1)&&open.some(p=>p[2]<-.1),'两半必须反向打开，不能整叠同轴旋转');
  const before=reverseFaces(m,.25),after=reverseFaces(m,.75);assert.notDeepEqual(before,after,'相同开口量的前后阶段属于不同折叠分支');
  const nearBefore=reverseFaces(m,.5-1e-7),nearAfter=reverseFaces(m,.5+1e-7);for(let i=0;i<nearBefore.length;i++)for(let j=0;j<nearBefore[i].length;j++)assert(Math.hypot(...nearBefore[i][j].slice(0,3).map((v,k)=>v-nearAfter[i][j][k]))<1e-5,'分支切换必须连续');
});
test('reverse: 刷新接续、未合拢禁止提交、取消和保痕展开',async()=>{
  const [,{sessionFaces,unfoldLast},{flattenHeldFold,validHeldFold,cancelHeldFold},{reverseFaces}]=await modules;
  const item=await start(),original=structuredClone(item.faces);item.heldFold.angle=117;
  const restored=JSON.parse(JSON.stringify(item));assert(validHeldFold(restored));assert.equal(JSON.stringify(sessionFaces(restored,restored.heldFold)),JSON.stringify(sessionFaces(item,item.heldFold)));
  assert.throws(()=>flattenHeldFold(restored),/100%/);cancelHeldFold(restored);assert.equal(JSON.stringify(restored.faces),JSON.stringify(original));
  item.heldFold.angle=180;const expected=reverseFaces(item.heldFold.reverseModel,1);flattenHeldFold(item);assert.deepEqual(item.faces,expected);assert(item.reverseModel);unfoldLast(item);
  const {pointOnFace}= (await modules)[5];for(const p of item.faces.flat()){const q=original.map(f=>pointOnFace(f,p.slice(3))).find(Boolean);assert(q);assert(Math.hypot(...q.map((v,i)=>v-p[i]))<1e-7)}
  assert(item.creases.length>0);
});
test('reverse: 退化目标、单层假反折和损坏序列必须拒绝',async()=>{
  const [,,,r]=await modules;const item=await start(),h=structuredClone(item.heldFold);
  assert.throws(()=>r.createReverseModel(item,{...h,dest:[0,1]}));
  assert.throws(()=>r.createReverseModel(item,{...h,scope:[h.scope[0]]}));
  const broken=structuredClone(h.reverseModel);broken.operations[0].order.pop();assert(!r.validReverseModel(broken));
  const badSource=structuredClone(item);badSource.faces[0][0][0]+=1;assert(!r.reverseSourceMatches(badSource,badSource.heldFold));
  const invalid=structuredClone(h.reverseModel);invalid.operations[0].origin[0]=NaN;assert(!r.validReverseModel(invalid));
  const badHeld=structuredClone(item);badHeld.heldFold.reverseModel=invalid;assert(!(await modules)[2].validHeldFold(badHeld));
});

// 旧存档保持可读取，但不再把旧显示排序当成新反折确认。
test('reverse: 旧夹层预览可取消但不能直接确认为内反折',async()=>{
  const [,,{validHeldFold,flattenHeldFold,cancelHeldFold}]=await modules;
  const item=await start();delete item.heldFold.reverseModel;assert(validHeldFold(item));
  assert.throws(()=>flattenHeldFold(item),/旧版夹层/);cancelHeldFold(item);assert.equal(item.heldFold,undefined);
});
