import {initExamples} from './examples.mjs';
import {createReverseModel} from './reverse-fold.mjs';
import {initCraneGuide} from './crane-guide.mjs';
import {axisDistance} from './crease-graph.mjs';
import {alignEdges,alignCrease,localCreaseTarget} from './edge-alignment.mjs';
import {petalLayout,petalFaces,petalTip,validPetalFold,finishPetal} from './petal-fold.mjs';
import {createFlapSelection} from './flap-selection.mjs';
import {collapseStart,collapseDrag,collapseProgress,screenFoldDrag,screenFoldProgress} from './coupled-fold.mjs';
import {createCollapseGuidance,collapseHint,petalHint} from './collapse-guidance.mjs';
import {foldScope,sessionFaces,sessionLayers,unfoldLast,validFoldHistory} from './fold-session.mjs';
import {createHandsControls} from './hands-controls.mjs';
import {createTouchControls} from './touch-controls.mjs';
import {createSelectionControls} from './selection-controls.mjs';
import {validPins,pinsMatch,changePins} from './material-selection.mjs';
import {createHandsView} from './hands-view.mjs';
import {supportPoint,materialPoint,validGripMetric} from './grip-paper.mjs';
import {isContinuous,handCurl,handPoint,movingPoint,pressLine,pressCoverage,pressSample,strokePress,pressedShape} from './hand-fold.mjs';
import {hasMiCreases,miAxes,validBaseFold,finishBase,baseFaces} from './base-fold.mjs';
import {createBaseControls} from './base-controls.mjs';
import {solveDragTarget} from './drag-projection.mjs';
import {initHUD,syncHUD} from './hud.mjs';
import * as scene from './scene.mjs';
import {sheet,bounds,corners,fold,cut,snapIndex} from './fold.mjs';
import {adjustedCurl,heldFaces,validHeldFold,flattenHeldFold,precreaseFold,cancelHeldFold} from './held-fold.mjs';
import {recordCreases,validPaperTopology,paperThickness,PAPER_THICKNESS,validThickness,LAYER_SPACING_VERSION,pointOnFace} from './paper-topology.mjs';
import {safeTurnCrease,resizedPaper,migratedLayerSpacing} from './paper-contact.mjs';
import {separationPick,sameCreaseAxis,orbitPoint,closestOrbitAngle} from './separate.mjs';
import {createPairControls} from './pair-controls.mjs';
import {sound,unlock,paperSound} from './sound.mjs';
const $=id=>document.getElementById(id),uid=()=>Date.now().toString(36)+Math.random().toString(36).slice(2,9);
const storageKey='gami.desks.v1';
try{$('precisionTools').checked=sessionStorage.getItem('gami.precision')==='on'}catch{ /* 临时存储受限时默认使用鼠标双手辅助。 */ }
let flapSelection=null,pairControls=null,baseControls=null,handsControls=null,paperSelection=null,touchControls=null,hud=null,basePreview=null,pressMode=false;
const handsView=createHandsView(),collapseGuidance=createCollapseGuidance();
let saves=JSON.parse(localStorage.getItem(storageKey)||'[]'),desk,id,tool='fold',selected=[],target=null,preview=null,previewLayers=null,candidate=null,gesture=null,history=[],timer,err='';
const current=()=>desk?.items.find(p=>p.id===id);
const allLayers=()=>$('allLayers').getAttribute('aria-pressed')==='true';
const safe=t=>String(t).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function say(t){$('message').textContent=t;clearTimeout(timer);timer=setTimeout(()=>$('message').textContent='',3200)}
function requireFreePaper(){if(!current()?.gripPins?.length)return true;say('纸上有固定点，请先解除固定');return false}
function ensurePins(item,faces){if(!pinsMatch(faces,item.gripPins))throw Error('这个动作会移动固定点，请解除固定或改选另一侧')}
function modal(title,html){$('title').textContent=title;$('content').innerHTML=html;if(!$('dialog').open)$('dialog').showModal()}
$('close').onclick=()=>$('dialog').close();
function paper(front='#66949b',back='#f4e8cd',thickness=PAPER_THICKNESS){
  return {id:uid(),front,back,thickness,seed:Math.floor(Math.random()*100000),faces:sheet(),x:0,y:0,rot:0,placed:false,folded:false};
}
function save(){
  desk.time=Date.now();desk.active=id;
  const next=[structuredClone(desk),...saves.filter(d=>d.id!==desk.id)];
  try{localStorage.setItem(storageKey,JSON.stringify(next));saves=next}catch{say('本机存储空间不足，请从浏览页导出桌面')}
}
function remember(){history.push(structuredClone(desk));if(history.length>25)history.shift()}
function savedAction(){save();reset();render()}
let snappedIndex=-1,snapAnchor=null,separateAxis=null;
function reset(){basePreview=null;snappedIndex=-1;snapAnchor=null;selected=[];target=null;preview=null;previewLayers=null;candidate=null;err=''}
function grid(){const r=$('rows').valueAsNumber,c=$('cols').valueAsNumber;return Number.isInteger(r)&&Number.isInteger(c)&&r>0&&c>0&&r*c>=2&&r*c<=64?[r,c]:null}
const isBase=()=>$('foldType').value==='base';
const isHand=()=>$('foldType').value==='hand';
const isPrecrease=()=>$('foldMode').value==='precrease';
const isDirect=()=>!$('precisionTools').checked;
function render(){
  const item=current(),g=grid(),base=basePreview||item?.baseFold;
  if(base)$('foldType').value='hand';
  if(base)$('baseType').value=base.type;
  const pending=!!item?.heldFold||!!base||!!item?.coupledFold;
  const miReady=!!base||(isBase()&&hasMiCreases(item));
  $('baseTools').hidden=true;
  $('baseType').disabled=!!base||!!baseControls?.busy;
  $('prepareBase').disabled=!!base||!!item?.heldFold||!!item?.placed;
  $('prepareBase').hidden=!isBase()||miReady;
  $('finishCoupled').hidden=!item?.coupledFold||tool!=='fold';
  $('finishCoupled').disabled=!item?.coupledFold||item.coupledFold.angle<165||!!gesture;
  $('finishBase').hidden=tool!=='fold'||!base;
  $('finishBase').disabled=!base||base.amount<.94||!!baseControls?.busy||!!gesture;
  const h=item?.heldFold;
  $('pressFold').hidden=tool!=='fold'||!isContinuous(h)||!!h?.inward;
  $('pressFold').disabled=!h||Math.abs(h.angle)<150||!!gesture;
  $('pressFold').setAttribute('aria-pressed',String(pressMode));
  $('pressFold').textContent=pressMode?'退出抹压':'抹压折线';
  $('add').disabled=!!gesture||!!pairControls?.busy||!!baseControls?.busy;
  const percent=Number(((item?paperThickness(item):PAPER_THICKNESS)*50).toPrecision(12));
  for(const key of ['thickness','thicknessValue']){$(key).value=percent;$(key).disabled=!item||!!base||!!gesture||!!pairControls?.busy||!!baseControls?.busy}
  if(item?.heldFold){$('foldType').value='hand';$('foldMode').value=item.heldFold.mode||'fold'}
  $('foldMode').disabled=pending||isBase()||!!gesture||!!pairControls?.busy;
  $('angleLabel').hidden=isHand()||isBase()||isPrecrease();
  $('cancelFold').hidden=!pending&&!preview&&!pairControls?.hasPreview;
  $('foldInside').hidden=!item?.heldFold||tool!=='fold';$('foldInside').setAttribute('aria-pressed',String(!!item?.heldFold?.inward));
  $('foldLiftLabel').hidden=!item?.heldFold||tool!=='fold';$('holdAngle').hidden=!item?.heldFold||tool!=='fold'||!!h?.inward;
  $('foldLift').value=Math.abs(candidate?.angle??item?.heldFold?.angle??180);$('foldLiftValue').textContent=h?.reverseModel?Math.round(Number($('foldLift').value)/1.8)+'%':$('foldLift').value+'°';
  $('foldLiftTitle').textContent=h?.reverseModel?'反折进度':'折角';
  $('flatten').textContent=h?.reverseModel?'合拢并确认':isPrecrease()?'生成折痕并还原':'压平';
  $('commit').textContent=isPrecrease()?'生成折痕并还原':'确认折叠';
  $('pairMode').disabled=pending||!!item?.placed;
  $('pairMode').setAttribute('aria-pressed',String(!!pairControls?.enabled));
  $('pairHint').textContent=pairControls?.enabled?'先选固定角，再拖另一层角；触屏双指抓编号角点':'拖动点或边展开 · 点折痕选择展开轴';
  $('foldType').disabled=pending||!!baseControls?.busy;
  for(const key of ['fold','separate','cut','place'])$(key+'Tools').hidden=tool!==key;
  if(tool==='fold'&&isBase()&&pending)$('foldTools').hidden=true;
  document.querySelectorAll('[data-tool]').forEach(b=>{b.classList.toggle('on',b.dataset.tool===tool);b.setAttribute('aria-pressed',String(b.dataset.tool===tool))});
  const busy=!!gesture||!!handsControls?.busy||!!baseControls?.busy||!!pairControls?.busy;
  for(const key of ['allLayers','supportPaper','fitPaper','releaseSupport'])$(key).disabled=busy||pending;
  for(const key of ['foldLift','foldInside','holdAngle'])$(key).disabled=busy;
  $('unfoldLast').disabled=!item?.foldHistory?.length||pending||busy;
  $('flipPaper').disabled=!item||pending||busy;
  $('releaseSupport').hidden=!handsControls?.support;
  $('undo').disabled=!history.length;$('commit').disabled=!preview;
  $('center').disabled=!selected.length||item?.placed;
  $('slice').disabled=!g||item?.placed||item?.folded||!!item?.creases?.length||pending;$('place').disabled=!item||item.placed||pending;
  $('rotate').disabled=!item?.placed;
  $('standPaper').disabled=!item||pending||busy;$('standPaper').setAttribute('aria-pressed',String(!!item?.standing));$('standPaper').textContent=item?.standing?'恢复平放':'竖起展示';
  $('center').hidden=isHand()||isBase();$('commit').hidden=isHand()||isBase()||tool!=='fold'||!preview;
  $('flatten').hidden=!isHand()||!item?.heldFold||tool!=='fold';$('flatten').disabled=!item?.heldFold||!!h?.inward&&(!h.reverseModel||Math.abs(h.angle)<179);
  const hints={fold:{hand:item?.heldFold?'继续拖动调整 · 压平留下折痕':'捏住角点或边折纸 · 拖空白环视',corner:'拖动角点指定目标，或点角后选「折向中心」。',multi:'依次点选多个角，再点纸面目标或选「折向中心」。',edge:'从一条边拖向目标位置，整边将沿平行折线翻折。'}[$('foldType').value],
    separate:item?.baseFold?'请先完成或取消米字收拢，再沿折痕分开。':item?.heldFold?'请先在「折叠」中压平，留下折痕后再分开。':item?.creases?.length?'抓住点或边展开 · 回拖收拢 · 松手保持':'这张纸还没有折痕，请先折叠并压平。',
    cut:item?.folded||item?.creases?.length?'请选择尚未折叠或预折痕的原纸。':g?'预览 '+g[0]+' × '+g[1]+'，共 '+g[0]*g[1]+' 片。':'请输入正整数，共 2 至 64 片。',
    place:'选中纸片后加入陈列；拖动成品可调整位置。拖空白处环视。'};
  if(tool==='fold'&&isPrecrease())hints.fold=item?.heldFold?'确认生成折痕并还原；取消弯折则不留痕。':'拖动点或边对齐，确认后留痕并还原起折前纸形。';
  $('hint').textContent=err||(item?.placed&&tool!=='place'?'已摆放的作品，可切换摆放工具移动或旋转。':hints[tool]);
  if(tool==='fold'&&isBase())$('hint').textContent=err||(base?'收拢 '+Math.round(base.amount*100)+'% · 向外拉可展开':miReady?'捏住两个高亮点向内收拢 · 支持双指':'先压出米字折痕，再捏高亮点向内收拢');
  if(tool==='fold'&&isContinuous(h)&&!err)$('hint').textContent=pressMode?'沿高亮线滑动压实 · '+Math.round(pressCoverage(candidate||h,pressLine(item,h))*100)+'%':'拖活动纸瓣沿轴翻动 · 合拢后可抹压';
  if(gesture?.locked&&!err)$('hint').textContent='沿折轴翻动 '+Math.round(Math.abs(candidate?.angle??h.angle))+'° · 松手保持';
  if(snappedIndex>=0&&!err)$('hint').textContent=gesture?.alignment?'边已对齐 · 松手后压平':'已吸附角点 · 拖远可解除';
  $('hint').title=$('hint').textContent;
  syncHUD({tool,busy:!!gesture||!!pairControls?.busy||!!baseControls?.busy,held:pending});
  $('studio').classList.toggle('directHands',isDirect());
  if(handsControls?.busy){for(const key of ['add','undo','thickness','thicknessValue','precisionTools'])$(key).disabled=true;$('cancelFold').hidden=false;syncHUD({tool,busy:true,held:pending})}
  else $('precisionTools').disabled=!!gesture;
  if(isDirect()&&tool==='fold'&&!err&&!gesture&&!handsControls?.busy)$('hint').textContent=h?'拖动继续折 · 点击压平留下折痕':'拖角或边对齐 · 松手后压平 · 右键空白环视';
  flapSelection?.refresh();
  touchControls?.refresh();
  if(touchControls&&isDirect()&&tool==='fold'&&!h&&!item?.baseFold&&!item?.coupledFold&&!err&&!gesture&&!handsControls?.busy)$('hint').textContent=touchControls.hint;
  if(isDirect()&&tool==='fold'&&base)$('hint').textContent=err||collapseHint(base,gesture?.action==='collapse');
  if(isDirect()&&tool==='fold'&&(item?.coupledFold||gesture?.action==='petal'))$('hint').textContent=err||petalHint(gesture?.action==='petal'?gesture.state:item.coupledFold,gesture?.action==='petal');
  if(h?.reverseModel&&!err){const progress=Math.abs(candidate?.angle??h.angle)/180;$('hint').textContent=progress<.5?'向右拖进度打开两侧纸层，可回拖':progress<.999?'继续向右，反折细尖并合拢纸层':'已完全合拢，可以确认内反折'}
  if(h?.inward&&!h.reverseModel&&!err)$('hint').textContent='这是旧版夹层预览，请重新点内反折或取消';
  $('hint').title=$('hint').textContent;
  scene.show(desk,id,preview,selected,g,tool,snappedIndex>=0?(snapAnchor||{point:target}):null,previewLayers,separateAxis,gesture?.separating?gesture.side:null,{hand:candidate||item?.heldFold,press:pressMode,base:tool==='fold'&&isBase()?(base||{type:$('baseType').value,amount:0}):null});
  if(handsControls?.busy){handsControls.refresh();return}
  if(isDirect()&&gesture&&['fold','crease','press','collapse','petal'].includes(gesture.action)){
    const uv=gesture.grabMaterial||gesture.material||gesture.uv||gesture.state?.tip||[0,0],faces=preview||heldFaces(item),support=handsControls?.support?.id===item.id?handsControls.support.uv:supportPoint(item.faces,uv);
    const a=materialPoint(faces,support),b=materialPoint(faces,uv);
    handsView.show([a&&scene.projectPaperPosition(item,a),b&&{...(gesture.pressScreen||scene.projectPaperPosition(item,b)),press:gesture.action==='press',label:gesture.action==='press'?'压':'抓'}]);
  }else{const pin=handsControls?.support,p=pin?.id===item?.id?materialPoint(heldFaces(item),pin.uv):null;handsView.show(p?[{...scene.projectPaperPosition(item,p),label:'按住'}]:[])}
}
function refreshCollapseGuidance(){
  const item=current(),base=basePreview||item?.baseFold;
  collapseGuidance.refresh({item,state:base,petal:gesture?.action==='petal'?gesture.state:item?.coupledFold,support:item&&handsControls?.support?.id===item.id?handsControls.support.uv:null,gesture,project:p=>scene.projectPaperPosition(item,p),enabled:!$('studio').hidden&&isDirect()&&tool==='fold'&&!item?.heldFold&&!item?.placed&&!handsControls?.busy&&(!gesture||['collapse','petal'].includes(gesture.action)),error:err});
}
function enter(d){
  touchControls?.reset();
  paperSelection?.clear();
  handsControls?.reset();
  baseControls?.cancel();pressMode=false;
  hud?.close();
  pairControls?.setEnabled(false);$('foldMode').value='fold';
  desk=structuredClone(d);id=desk.active||desk.items[0].id;history=[];reset();separateAxis=null;tool='fold';
  let migrated=false,warning='';
  desk.items=desk.items.map(item=>{
    try{const next=migratedLayerSpacing(item);migrated||=next!==item;return next}
    catch{warning='部分旧纸形暂时无法安全增加间隙，已保留原形，请先展开纸张';return item}
  });
  if(current()?.gripPins?.length)$('precisionTools').checked=false;
  $('dialog').close();$('home').hidden=true;$('studio').hidden=false;scene.mode(false);render();
  if(migrated)save();if(warning)say(warning);
}
function home(){
  touchControls?.reset();
  paperSelection?.clear();
  handsControls?.reset();
  baseControls?.cancel();pressMode=false;
  hud?.close();
  pairControls?.setEnabled(false);
  if(gesture)finishGesture({type:'pointercancel',pointerId:gesture.pid});
  $('studio').hidden=true;$('paperTools').hidden=true;$('home').hidden=false;scene.mode(true);$('resume').disabled=!saves.length;
  $('last').textContent=saves.length?saves[0].name:'暂无存档';
  $('new').classList.toggle('lead',!saves.length);$('resume').classList.toggle('lead',!!saves.length);
}
$('homeBtn').onclick=home;$('resume').onclick=()=>enter(saves[0]);
// 滑动仅同步输入，确认时才计算厚度过渡并保存一次，避免拖动期间反复求解接触。
function changeThickness(value){
  const item=current();if(!item)return;
  if(gesture||handsControls?.busy||pairControls?.busy||baseControls?.busy||item.baseFold){say('请先完成当前折叠，再调整厚度');render();return}
  const thickness=Number(value)/50;
  if(thickness===paperThickness(item)){render();return}
  try{
    const next=resizedPaper(item,thickness,heldFaces(item));
    remember();Object.assign(item,next);savedAction();
  }catch(error){say(error.message);render()}
}
$('thickness').oninput=()=>{$('thicknessValue').value=Number(Number($('thickness').value).toFixed(4))};
$('thicknessValue').oninput=()=>{if($('thicknessValue').value!=='')$('thickness').value=$('thicknessValue').value};
$('thickness').onchange=()=>changeThickness($('thicknessValue').value);
$('thicknessValue').onchange=()=>changeThickness($('thicknessValue').value);
function setup(add){
  modal(add?'添一张纸':'新建折纸',(add?'':'<label>桌面名称<input id="deskName" type="text" maxlength="40" value="窗前的折纸"></label>')+'<label>纸样　水彩</label><label>正面颜色<input id="front" type="color" value="#668f99"></label><label><input id="double" type="checkbox">双面着色</label><label>背面颜色<input id="back" type="color" value="#c77e68" disabled></label><label>纸张厚度<input id="newThickness" type="number" min="0.05" max="1" step="0.001" value="'+(PAPER_THICKNESS*50)+'">% <small>原纸边长</small></label><button class="primary" id="startDesk">开始折纸</button>');
  $('double').onchange=()=>$('back').disabled=!$('double').checked;
  $('startDesk').onclick=()=>{
    const thickness=$('newThickness').valueAsNumber/50;
    if(!validThickness(thickness)){say('厚度请输入原纸边长的 0.05%～1%');return}
    const p=paper($('front').value,$('double').checked?$('back').value:'#f5ead3',thickness);
    if(add){pressMode=false;remember();desk.items.push(p);id=p.id;tool='fold';$('dialog').close();savedAction();return}
    enter({version:1,id:uid(),name:$('deskName').value.trim()||'窗前的折纸',items:[p],active:p.id});save();
  };
}
$('new').onclick=()=>setup(false);$('add').onclick=()=>setup(true);
function exportDesk(d){
  const url=URL.createObjectURL(new Blob([JSON.stringify(d)],{type:'application/json'})),a=document.createElement('a');
  a.href=url;a.download=d.name+'.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1500);
}
$('browse').onclick=()=>{
  modal('浏览桌面',saves.length?'':'<p>还没有保存的桌面。</p><button id="emptyNew">新建折纸</button>');
  if(!saves.length){$('emptyNew').onclick=()=>setup(false);return}
  for(const d of saves){
    const row=document.createElement('div');row.className='saveRow';
    row.innerHTML='<canvas width="90" height="62"></canvas><span>'+safe(d.name)+'<br><small>'+d.items.length+' 张纸 · '+new Date(d.time).toLocaleDateString()+'</small></span><button>打开</button><button>导出</button>';
    const ctx=row.querySelector('canvas').getContext('2d');ctx.fillStyle='#aa865e';ctx.fillRect(0,0,90,62);
    for(const p of d.items){ctx.save();ctx.translate(45+p.x*8,31+p.y*8);ctx.rotate(-p.rot);ctx.fillStyle=p.front;for(const f of heldFaces(p)){ctx.beginPath();f.forEach(([x,y],i)=>i?ctx.lineTo(x*8,y*8):ctx.moveTo(x*8,y*8));ctx.closePath();ctx.fill()}ctx.restore()}
    const [open,download]=row.querySelectorAll('button');open.onclick=()=>{enter(d);tool='place';render()};download.onclick=()=>exportDesk(d);$('content').append(row);
  }
};
function valid(d){
  const num=n=>Number.isFinite(n)&&Math.abs(n)<10000, color=c=>/^#[0-9a-f]{6}$/i.test(c);
  return d?.version===1&&typeof d.name==='string'&&d.name.length<=100&&Array.isArray(d.items)&&d.items.length>0&&d.items.length<=512&&new Set(d.items.map(i=>i.id)).size===d.items.length&&d.items.every(i=>(i.elevation===undefined||num(i.elevation))&&validFoldHistory(i)&&validGripMetric(i.gripMetric)&&typeof i.id==='string'&&color(i.front)&&color(i.back)&&Number.isInteger(i.seed)&&[i.x,i.y,i.rot].every(num)&&Array.isArray(i.faces)&&i.faces.length>0&&i.faces.length<=512&&i.faces.every(f=>Array.isArray(f)&&f.length>=3&&f.length<=128&&f.every(p=>Array.isArray(p)&&p.length===5&&p.every(num)))&&validHeldFold(i)&&validBaseFold(i)&&validPetalFold(i)&&validPaperTopology(i)&&validPins(i.gripPins)&&pinsMatch(heldFaces(i),i.gripPins));
}
// 示例必须通过同一存档校验；先保存独立副本，失败时保留当前工作台和旧作。
initExamples({onHome:home,openCopy(data,copyTool='place'){
  if(!valid(data))throw Error('示例存档无效，无法打开');
  const copy=structuredClone(data);copy.id=uid();copy.name='千纸鹤 · 示例副本';copy.time=Date.now();copy.active=copy.items[0].id;
  const next=[copy,...saves];
  try{localStorage.setItem(storageKey,JSON.stringify(next))}catch{throw Error('本机空间不足，请先导出已有作品')}
  saves=next;enter(copy);tool=copyTool;scene.reframe();render();
}});
$('import').onclick=()=>$('file').click();$('file').onchange=async()=>{
  const f=$('file').files[0];$('file').value='';if(!f)return;
  try{if(f.size>4e6)throw Error();const d=JSON.parse(await f.text());if(!valid(d))throw Error();
    modal('导入桌面','<p>'+safe(d.name)+' · '+d.items.length+' 张纸</p><button class="primary" id="confirmImport">作为副本打开</button>');
    $('confirmImport').onclick=()=>{d.id=uid();d.active=d.items[0].id;enter(d);save()};
  }catch{say('文件损坏、过大或版本不支持')}
};
function foldEndpoints(){
  if(gesture?.alignment)return gesture.alignment;
  if(gesture?.locked)return {starts:gesture.locked.starts,dest:gesture.locked.dest};
  const item=current(),pts=corners(item.faces);
  let starts=isHand()&&gesture?.pick?[gesture.pick]:selected.map(i=>pts[i]),dest=target;
  if(($('foldType').value==='edge')||(isHand()&&gesture?.kind==='edge')){
    const a=starts[0],b=gesture?.other||pts[(selected[0]+1)%pts.length],dx=b[0]-a[0],dy=b[1]-a[1],len=Math.hypot(dx,dy);
    const mid=[(a[0]+b[0])/2,(a[1]+b[1])/2],nx=-dy/len,ny=dx/len,d=(target[0]-mid[0])*nx+(target[1]-mid[1])*ny;
    starts=[mid];dest=[mid[0]+nx*d,mid[1]+ny*d];
  }
  if(isDirect()&&gesture?.kind==='corner'&&gesture.controls&&starts.length===1&&Math.hypot(starts[0][0]-dest[0],starts[0][1]-dest[1])>1e-6){
    const hinge=alignCrease(starts[0],dest,gesture.controls.edges,gesture.face,.24);
    const distance=axisDistance(starts[0],dest),points=gesture.controls.points.map(p=>p.point).filter(p=>Math.abs(distance(p))<.045);
    let pair=null,span=.18;
    for(const a of points)for(const b of points){const d=Math.hypot(a[0]-b[0],a[1]-b[1]);if(d>span){pair=[a,b];span=d}}
    if(pair){const [a,b]=pair,dx=b[0]-a[0],dy=b[1]-a[1],t=((starts[0][0]-a[0])*dx+(starts[0][1]-a[1])*dy)/(dx*dx+dy*dy),reflected=[2*(a[0]+t*dx)-starts[0][0],2*(a[1]+t*dy)-starts[0][1]];if(Math.hypot(reflected[0]-dest[0],reflected[1]-dest[1])<.09)dest=reflected}
    if(!pair){const anchor=points.filter(p=>Math.hypot(p[0]-starts[0][0],p[1]-starts[0][1])>.12&&Math.abs(distance(p))<.025).sort((a,b)=>Math.abs(distance(a))-Math.abs(distance(b)))[0];if(anchor){const dx=starts[0][0]-dest[0],dy=starts[0][1]-dest[1],den=dx*dx+dy*dy,t=((starts[0][0]-anchor[0])*dx+(starts[0][1]-anchor[1])*dy)/den;dest=[starts[0][0]-2*t*dx,starts[0][1]-2*t*dy]}}
    dest=localCreaseTarget(item.faces,starts[0],dest,hinge,gesture.material,gesture.face,allLayers());
  }
  return {starts,dest};
}
function makePreview(curl=0){
  preview=null;previewLayers=null;candidate=null;err='';if(!selected.length||!target)return;
  const {starts,dest}=foldEndpoints();
  const item=current();
  const angle=isHand()?(gesture?.angle??180*scene.facingSign()):isPrecrease()?180:+$('angle').value;
  try{
    const scope=gesture?.locked?.scope||(isDirect()&&gesture?.material?foldScope(item,starts[0],dest,gesture.material,gesture.face,allLayers()):undefined);
    preview=sessionFaces(item,{starts,dest,angle,curl,scope});
    ensurePins(item,preview);
    const group=paperSelection?.uvs||[];
    if(group.length>1&&isHand()&&gesture){
      const moving=group.map(uv=>materialPoint(item.faces,uv)).filter(Boolean).map(axisDistance(starts[0],dest));
      if(moving.some(d=>d>1e-7)&&moving.some(d=>d< -1e-7))throw Error('选区跨越了折轴，请选择同一侧的点边');
    }
    if(!validPaperTopology({...item,faces:preview,layers:undefined}))throw Error('纸面分区过多，请减少折叠次数');
    if(isHand())candidate={...(gesture.legacy?{}:{handVersion:2,foldSign:gesture.locked?.foldSign||Math.sign(angle)||scene.facingSign()}),starts,dest,angle,curl,...(scope?{scope}:{}),...(gesture.locked?.inward?{inward:true}:{}),...(isPrecrease()?{mode:'precrease'}:{}),kind:gesture.kind,index:selected[0],...(gesture.pick?{pick:gesture.pick}:{}),...(gesture.material?{material:gesture.material}:{}),...(gesture.other?{other:gesture.other}:{}),...(snappedIndex>=0?{snapped:true,...(snapAnchor?.uv?{snapTarget:snapAnchor.uv}:{})}:{})};
    const pin=handsControls?.support;
    if(isDirect()&&candidate&&pin?.id===item.id){
      const point=materialPoint(item.faces,pin.uv);
      if(point&&movingPoint(candidate,point)){candidate=null;throw Error('扶纸点在活动纸瓣上，请右键换到另一侧')}
    }
  }catch(e){preview=null;candidate=null;err=e.message}
}
$('allLayers').onclick=()=>{$('allLayers').setAttribute('aria-pressed',String(!allLayers()));$('allLayers').textContent=allLayers()?'整叠折叠':'当前纸瓣'};
$('unfoldLast').onclick=()=>{
  const item=current(),next=structuredClone(item);
  try{unfoldLast(next);ensurePins(item,next.faces)}catch(error){say(error.message);return}
  remember();desk.items[desk.items.indexOf(item)]=next;savedAction();
};
$('flipPaper').onclick=()=>{if(!current()||gesture||current().heldFold||current().baseFold||current().coupledFold||!requireFreePaper())return;remember();current().flipped=!current().flipped;savedAction()};
$('supportPaper').onclick=()=>{touchControls.setAction('support');render();say('点纸角或折痕交点按住，再拖另一处')};
$('fitPaper').onclick=()=>{scene.reframe();render()};
$('releaseSupport').onclick=()=>{handsControls.reset();render()};
$('center').onclick=()=>{snappedIndex=-1;const [a,b,c,d]=bounds(current().faces);target=[(a+c)/2,(b+d)/2];makePreview();render()};
$('angle').oninput=()=>{$('degrees').textContent=$('angle').value+'°';makePreview();render();paperSound('drag')};
$('foldType').onchange=()=>{baseControls?.cancel();pressMode=false;reset();render()};
$('precisionTools').onchange=()=>{
  flapSelection?.clear();
  if($('precisionTools').checked&&!requireFreePaper()){$('precisionTools').checked=false;return}
  paperSelection?.clear();
  touchControls?.reset();
  try{sessionStorage.setItem('gami.precision',$('precisionTools').checked?'on':'off')}catch{ /* 存储失败不阻断当前工具切换。 */ }
  handsControls?.reset();pairControls?.setEnabled(false);pressMode=false;tool='fold';$('foldType').value='hand';
  if(!current()?.heldFold)$('foldMode').value='fold';
  reset();render();
};
$('baseType').onchange=()=>{reset();render()};
$('pressFold').onclick=()=>{pressMode=!pressMode;reset();render()};
$('prepareBase').onclick=()=>{
  const item=current();if(!item||item.heldFold||item.baseFold||item.placed)return;
  const next=structuredClone(item);
  try{for(const [start,dest] of miAxes(next))precreaseFold(next,[start],dest)}catch(error){say(error.message);return}
  remember();desk.items[desk.items.indexOf(item)]=next;savedAction();paperSound('fold');
};
$('finishCoupled').onclick=()=>{const item=current(),next=structuredClone(item);try{finishPetal(next);ensurePins(item,next.faces)}catch(error){say(error.message);return}remember();desk.items[desk.items.indexOf(item)]=next;savedAction();paperSound('fold')};
$('finishBase').onclick=()=>{
  const item=current();if(!item?.baseFold||baseControls.busy)return;const next=structuredClone(item);
  try{finishBase(next);ensurePins(item,next.faces)}catch(error){say(error.message);return}
  remember();desk.items[desk.items.indexOf(item)]=next;$('foldType').value='hand';savedAction();paperSound('fold');
};
$('foldMode').onchange=()=>{reset();render()};
function commitFold(){
  if(!preview)return;
  const item=current(),{starts,dest}=foldEndpoints(),next=structuredClone(item);
  try{
    if(isPrecrease())precreaseFold(next,starts,dest);
    else{
      if(Math.abs(+$('angle').value)===180)recordCreases(next,starts,dest);
      next.faces=preview;delete next.layers;delete next.layerSpacingVersion;next.folded=true;
    }
  }catch(e){say(e.message);return}
  // 候选全部校验后一次替换；预折痕的原层位移不能被普通压平清理逻辑删除。
  remember();desk.items[desk.items.indexOf(item)]=next;paperSound('fold');savedAction();
}
$('commit').onclick=commitFold;
$('foldInside').onclick=()=>{
  const item=current();if(!item?.heldFold)return;const next=structuredClone(item),h=next.heldFold;
  try{
    if(h.reverseModel){delete h.reverseModel;delete h.inward;h.angle=(h.foldSign||1)*180}
    else{if(h.mode==='precrease')throw Error('请先取消预折痕预览，切换为实际折叠后再做内反折');h.reverseModel=createReverseModel(next,h);h.handVersion=2;h.foldSign=h.foldSign||Math.sign(h.angle)||1;h.inward=true;h.angle=0;h.curl=0;delete h.pressed}
    ensurePins(item,sessionFaces(next,h));
  }catch(error){say(error.message);return}
  pressMode=false;remember();desk.items[desk.items.indexOf(item)]=next;savedAction();
};
$('foldLift').oninput=()=>{const item=current();if(!item?.heldFold)return;try{candidate={...item.heldFold,angle:(item.heldFold.foldSign||Math.sign(item.heldFold.angle)||1)*Number($('foldLift').value),curl:0};delete candidate.pressed;preview=sessionFaces(item,candidate);previewLayers=sessionLayers(item,candidate,preview);ensurePins(item,preview);render()}catch(error){reset();say(error.message);render()}};
$('foldLift').onchange=()=>{if(!candidate)return;remember();current().heldFold=structuredClone(candidate);savedAction()};
$('holdAngle').onclick=()=>{const item=current(),next=structuredClone(item);try{flattenHeldFold(next,true);ensurePins(item,next.faces)}catch(error){say(error.message);return}remember();desk.items[desk.items.indexOf(item)]=next;savedAction()};
$('flatten').onclick=()=>{
  const item=current();if(!item?.heldFold||gesture)return;
  const next=structuredClone(item);
  try{if(isPrecrease())precreaseFold(next,next.heldFold.starts,next.heldFold.dest,next.heldFold.scope);else flattenHeldFold(next);ensurePins(item,heldFaces(next))}catch(e){say(e.message);return}
  pressMode=false;remember();desk.items[desk.items.indexOf(item)]=next;paperSound('fold');savedAction();
};
// 先解除手势身份，再释放捕获；迟到的 pointerup/lostpointercapture 不得重新保存预览。
$('cancelFold').onclick=()=>{
  if(handsControls?.busy){handsControls.cancel();return}
  baseControls?.cancel();pressMode=false;
  const g=gesture;gesture=null;
  for(const pid of [g?.pid,g?.second])if(pid!==undefined&&$('view').hasPointerCapture(pid))$('view').releasePointerCapture(pid);
  pairControls?.reset();const item=current();
  if((item?.baseFold||item?.heldFold||item?.coupledFold)&&!pinsMatch(item.faces,item.gripPins)){say('取消弯折会移动固定点，请先解除固定');reset();render();return}
  if(item?.coupledFold){remember();delete item.coupledFold;save()}
  if(item?.baseFold){remember();delete item.baseFold;save()}
  if(item?.heldFold){remember();cancelHeldFold(item);save()}
  reset();render();
};
$('pairMode').onclick=()=>{
  if(gesture)finishGesture({type:'pointercancel',pointerId:gesture.pid});
  reset();pairControls.setEnabled(!pairControls.enabled);render();
};
document.querySelectorAll('[data-tool]').forEach(b=>b.onclick=()=>{
  flapSelection?.clear();
  if(b.dataset.tool!=='fold'&&!requireFreePaper())return;
  paperSelection?.clear();
  touchControls?.reset();
  handsControls?.reset();
  pairControls?.setEnabled(false);
  if(gesture)finishGesture({type:'pointercancel',pointerId:gesture.pid});
  baseControls?.cancel();pressMode=false;
  tool=b.dataset.tool;separateAxis=null;reset();render();
});
for(const k of ['rows','cols'])$(k).oninput=()=>{if($('link').checked)$(k==='rows'?'cols':'rows').value=$(k).value;render()};
$('link').onchange=()=>{if($('link').checked)$('cols').value=$('rows').value;render()};
document.querySelectorAll('[data-size]').forEach(b=>b.onclick=()=>{$('rows').value=$('cols').value=b.dataset.size;render()});
$('slice').onclick=()=>{
  if(!requireFreePaper())return;paperSelection?.clear();
  const item=current();if(!grid()||item.folded||item.creases?.length||item.placed||item.heldFold||item.baseFold)return;
  const pieces=cut(item.faces,...grid()).map(f=>({...item,id:uid(),faces:f}));
  remember();desk.items.splice(desk.items.indexOf(item),1,...pieces);id=pieces[0].id;tool='fold';paperSound('cut');savedAction();
};
$('place').onclick=()=>{if(!requireFreePaper()||current()?.heldFold||current()?.baseFold)return;remember();current().placed=true;paperSound('place');savedAction()};
$('standPaper').onclick=()=>{const item=current();if(!item||item.heldFold||item.baseFold||item.coupledFold||gesture)return;remember();item.standing=!item.standing;scene.reframe();savedAction()};
$('rotate').onclick=()=>{if(!requireFreePaper())return;remember();current().rot+=Math.PI/12;savedAction()};
$('undo').onclick=()=>{paperSelection?.clear();handsControls?.reset();baseControls?.cancel();pressMode=false;pairControls?.reset();if(gesture)finishGesture({type:'pointercancel',pointerId:gesture.pid});if(history.length){desk=history.pop();id=desk.active||desk.items[0].id;savedAction()}};
function local(item,w){const dx=w[0]-item.x,dy=w[1]-item.y,c=Math.cos(item.rot),s=Math.sin(item.rot);return [dx*c-dy*s,(dx*s+dy*c)*(item.flipped?-1:1)]}
function nearestIndex(pts,q,edge){
  const distances=pts.map((p,i)=>{
    const b=pts[(i+1)%pts.length],dx=b[0]-p[0],dy=b[1]-p[1];
    const t=edge?Math.max(0,Math.min(1,((q[0]-p[0])*dx+(q[1]-p[1])*dy)/(dx*dx+dy*dy))):0;
    return Math.hypot(q[0]-p[0]-dx*t,q[1]-p[1]-dy*t);
  });
  const d=Math.min(...distances);return [distances.indexOf(d),d];
}
// 屏幕上几乎重合的纸层不能仅凭亚像素距离决定抓取，否则左右边会落在不同纸瓣。
// 只在同一材料三维位置的点/线段中优先靠近观察者的一层，邻近独立折线仍按距离拾取。
function frontControl(candidates,radius,geometry,depth){
  const nearest=candidates[0];if(!nearest||nearest.distance>radius)return null;
  const origin=geometry(nearest.value),near=(a,b)=>Math.hypot(...a.slice(0,3).map((n,i)=>n-b[i]))<1e-6;
  let chosen=nearest;
  for(const candidate of candidates){
    if(candidate.distance>radius)continue;
    const points=geometry(candidate.value);
    const same=origin.every((p,i)=>near(p,points[i]))||origin.every((p,i)=>near(p,points[points.length-1-i]));
    if(same&&depth(candidate.value)<depth(chosen.value))chosen=candidate;
  }
  return chosen;
}
function hitPaperControl(item,e,faces=item.faces){
  const chosen=faces===item.faces&&flapSelection?.pick(e);if(chosen)return chosen;
  const controls=scene.paperControls(item,faces),cursor=[e.clientX,e.clientY],radius=e.pointerType==='touch'?24:14;
  const points=controls.points.map(p=>({value:p,distance:Math.hypot(p.screen.x-cursor[0],p.screen.y-cursor[1])})).sort((a,b)=>a.distance-b.distance||a.value.screen.distance-b.value.screen.distance);
  const edges=controls.edges.map(edge=>{
    const [a,b]=edge.screens,dx=b.x-a.x,dy=b.y-a.y,den=dx*dx+dy*dy;
    const t=den?Math.max(0,Math.min(1,((cursor[0]-a.x)*dx+(cursor[1]-a.y)*dy)/den)):0;
    // 屏幕线段参数需还原透视深度，斜视时才能抓住指针下的材料位置。
    const materialT=t*a.depth/((1-t)*b.depth+t*a.depth);
    return {value:{...edge,grabUV:edge.a.map((v,i)=>v+(edge.b[i]-v)*materialT)},distance:Math.hypot(cursor[0]-a.x-dx*t,cursor[1]-a.y-dy*t)};
  }).sort((a,b)=>a.distance-b.distance);
  const point=frontControl(points,radius,p=>[p.point],p=>p.screen.distance),edge=frontControl(edges,radius,p=>p.points,p=>p.midScreen.distance);
  return {controls,point:point?.value||null,edge:edge?.value||null,distance:point?.distance??edge?.distance??Infinity};
}
function beginCrease(item,edge,options,extra={}){
  Object.assign(gesture,{action:'crease',edge,edgeOptions:options,faces:structuredClone(item.faces),layers:item.layers?structuredClone(item.layers):undefined,spacingVersion:item.layers?(item.layerSpacingVersion??0):LAYER_SPACING_VERSION,...extra});
}
function beginSeparation(item,e){
  if(pairControls?.enabled){gesture.action='orbit';return}
  reset();
  if(item.heldFold||item.baseFold||item.placed){render();return}
  const {controls,point,edge}=hitPaperControl(item,e);
  if(!point&&!edge){gesture.action='orbit';render();return}
  const pick=separationPick(item,point,edge,separateAxis);
  if(!pick){err='所选点或边还没有可展开的折痕，请先折叠并压平。';render();return}
  const value=pick.edge,face=item.faces[value.face];
  value.points=[pointOnFace(face,value.a),pointOnFace(face,value.b)];
  value.screens=value.points.map(p=>scene.projectedFacePoint(item,value.face,p));
  value.midScreen=scene.projectedFacePoint(item,value.face,value.points[0].map((v,i)=>(v+value.points[1][i])/2));
  const center=face.reduce((sum,p)=>sum.map((v,i)=>v+p[i]/face.length),[0,0,0]);
  value.centerScreen=scene.projectedFacePoint(item,value.face,center);
  const options=pick.direct?controls.edges.filter(p=>p.crease&&sameCreaseAxis(p,value)):[value];
  separateAxis={a:value.a,b:value.b};
  beginCrease(item,value,options,{separating:true,side:pick.side||Math.sign((value.b[0]-value.a[0])*(value.centerUV[1]-value.a[1])-(value.b[1]-value.a[1])*(value.centerUV[0]-value.a[0])),handleUV:pick.handleUV,direct:pick.direct});
  render();
}
// 起拖保存表面抓取点及按下偏移；每次移动按真实投影求角，接触扫描仍处理整张纸。
function separationAngle(item,g,e){
  if(!g.orbit){
    const uv=g.direct?g.edge.centerUV:g.handleUV,face=g.faces[g.edge.face];
    const anchor=scene.projectedFacePoint(item,g.edge.face,pointOnFace(face,uv));
    const local=anchor.local,point=[local[0],local[2],local[1]];
    const a=pointOnFace(face,g.edge.a),b=pointOnFace(face,g.edge.b);
    const project=angle=>scene.projectPaperPosition(item,orbitPoint(point,a,b,angle));
    const start=project(0);
    let min=-180,max=180;
    for(const sign of [-1,1]){
      const probe=safeTurnCrease(g.faces,g.edge,g.side,0,sign*3,paperThickness(item),g.layers,g.spacingVersion);
      if(probe.blocked&&Math.abs(probe.angle)<.5){if(sign<0)min=0;else max=0}
    }
    g.orbit={project,start,min,max};
  }
  const {project,start,min,max}=g.orbit;
  return closestOrbitAngle(project,{x:start.x+e.clientX-g.x,y:start.y+e.clientY-g.y},g.safeAngle||0,min,max);
}
$('view').onpointerdown=e=>{
  if($('studio').hidden||pairControls?.busy)return;
  if(flapSelection?.down(e))return;
  const action=touchControls.action(e);
  if(!gesture&&!handsControls.busy&&action.kind==='press'&&(!current()?.heldFold&&!current()?.creases?.length||current()?.heldFold&&Math.abs(current().heldFold.angle)<150)){say('先将纸瓣折到接近合拢，再沿折线抹压');return}
  if(!gesture&&!handsControls.busy&&isDirect()&&tool==='fold'&&action.kind==='support'){
    const hit=paperSelection.pick(e)||scene.gripHit(e);if(!hit)return;
    gesture={pid:e.pointerId,action:'support',uv:hit.uv,x:e.clientX,y:e.clientY,cancelled:false};$('view').setPointerCapture(e.pointerId);return;
  }
  if(!gesture&&!handsControls.busy&&!action.whole&&!['press','support'].includes(action.kind)&&paperSelection.prepare(e))return;
  if(!gesture&&!handsControls.busy&&isDirect()&&tool==='fold'&&e.button===0&&!action.whole&&action.kind==='move'&&current()?.baseFold){
    const item=current(),hit=hitPaperControl(item,e,heldFaces(item)),uv=hit.point?.uv||hit.edge?.grabUV;
    if(uv){
      try{const state=structuredClone(item.baseFold),drag=collapseDrag(item,state,uv,{x:e.clientX,y:e.clientY},p=>scene.projectPaperPosition(item,p));gesture={pid:e.pointerId,action:'collapse',state,uv,drag,x:e.clientX,y:e.clientY};$('view').setPointerCapture(e.pointerId);render()}catch(error){say(error.message)}
    }
    else say('继续拖动收拢的纸角，或压实、取消当前折叠');
    return;
  }
  if(!gesture&&!handsControls.busy&&isDirect()&&tool==='fold'&&e.button===0&&!action.whole&&['move','lift'].includes(action.kind)&&!current()?.heldFold&&!current()?.baseFold){
    const item=current(),hit=hitPaperControl(item,e,item?.coupledFold?heldFaces(item):item.faces),uv=hit.point?.uv;
    const state=item.coupledFold||(uv&&petalLayout(item,uv)?{version:1,kind:'petal',tip:uv,angle:0,sign:scene.facingSign()}:null);
    if(item.coupledFold&&(!uv||Math.hypot(uv[0]-state.tip[0],uv[1]-state.tip[1])>1e-6)){say('请继续拖当前上层纸角，或先压实、取消');return}
    if(state&&uv){
      try{const origin={x:e.clientX,y:e.clientY},project=angle=>scene.projectPaperPosition(item,petalTip(item,state,angle)),drag=screenFoldDrag(origin,project(0),project(180),state.angle/180);gesture={pid:e.pointerId,action:'petal',state:structuredClone(state),drag,x:e.clientX,y:e.clientY};$('view').setPointerCapture(e.pointerId);render()}catch(error){say(error.message)}
      return;
    }
  }
  if(current()?.heldFold?.reverseModel&&!gesture){gesture={pid:e.pointerId,x:e.clientX,y:e.clientY,lastX:e.clientX,lastY:e.clientY,action:'orbit'};$('view').setPointerCapture(e.pointerId);return}
  if(!gesture){const handled=handsControls.down(e);if(handled||handsControls.busy)return}
  if(isDirect()&&e.button!==0){gesture={pid:e.pointerId,x:e.clientX,y:e.clientY,lastX:e.clientX,lastY:e.clientY,action:'orbit'};$('view').setPointerCapture(e.pointerId);return}
  if(isDirect()&&(e.altKey||action.kind==='press')&&current()?.heldFold&&Math.abs(current().heldFold.angle)>=150)pressMode=true;
  if(!gesture&&tool==='fold'&&isBase()&&baseControls.down(e))return;
  if(gesture){
    if(e.pointerType==='touch'&&gesture.action==='orbit'&&!gesture.second){
      gesture.second=e.pointerId;gesture.secondX=e.clientX;gesture.secondY=e.clientY;
      gesture.span=Math.hypot(e.clientX-gesture.lastX,e.clientY-gesture.lastY);
      $('view').setPointerCapture(e.pointerId);
    }
    return;
  }
  const hit=scene.pointer(e);
  // 纸边和折痕恰在两个面片的接缝上时，射线可能未命中三角面；仍按可见点边的屏幕容差拾取。
  if(!hit.id&&(tool==='fold'||tool==='separate')){
    let closest=Infinity;
    for(const item of desk.items){
      if(item.placed)continue;
      const control=hitPaperControl(item,e,item.heldFold?heldFaces(item):item.faces);
      if(control.distance<closest){closest=control.distance;hit.id=item.id}
    }
  }
  $('view').setPointerCapture(e.pointerId);
  gesture={pid:e.pointerId,x:e.clientX,y:e.clientY,lastX:e.clientX,lastY:e.clientY,start:hit.world,action:'orbit',touchMode:action.kind};
  if(!hit.id&&(tool==='fold'||tool==='separate')){flapSelection?.clear();if(isDirect()&&e.button===0&&e.pointerType!=='touch')gesture.action='select';reset();render()}
  if(!hit.id||!hit.world)return;
  if(id!==hit.id){pressMode=false;pairControls?.reset();id=hit.id;separateAxis=null;reset()}const item=current();
  gesture.action='select';
  if(tool==='separate'||isDirect()&&action.kind==='open'){beginSeparation(item,e);return}
  if(tool==='place'&&item.placed){gesture.action='move';gesture.origin=[item.x,item.y]}
  if(tool==='fold'&&!item.placed){
    const pts=corners(item.faces),q=local(item,hit.world),type=$('foldType').value;
    if(isBase()){gesture.action='orbit';render();return}
    if(pressMode&&item.heldFold){
      const line=pressLine(item),a=scene.projectPaperPosition(item,line.a),b=scene.projectPaperPosition(item,line.b);
      Object.assign(gesture,{action:'press',pressScreen:{x:e.clientX,y:e.clientY},quickPress:isDirect()&&(e.altKey||action.kind==='press'),line,a,b,pressPrevious:pressSample({x:e.clientX,y:e.clientY},a,b,e.pointerType==='touch'?30:20),pressState:structuredClone(item.heldFold)});
      render();return;
    }
    if(item.heldFold){
      const h=item.heldFold,hit=hitPaperControl(item,e,heldFaces(item));
      if(!hit.point&&!hit.edge){gesture.action='orbit';return}
      if(isContinuous(h)){
        const uv=hit.point?.uv||hit.edge.grabUV,source=item.faces.map(face=>pointOnFace(face,uv)).find(Boolean);
        if(!source||!movingPoint(h,source)){gesture.action='orbit';say('请抓折线另一侧的活动纸瓣');return}
        const shape=pressedShape(item,h);delete shape.pressed;
        reset();selected=[h.index];target=h.dest.slice();
        const base=scene.projectedMaterialPoint(item,uv),raw=scene.projectPaperPosition(item,handPoint(item,shape,source,shape.angle));
        Object.assign(gesture,{action:'fold',locked:shape,kind:h.kind,pick:h.pick,other:h.other,material:h.material,grabMaterial:uv,source,angle:shape.angle,baseTarget:h.dest.slice(),baseScreen:base,surfaceOffset:{x:base.x-raw.x,y:base.y-raw.y}});
        render();return;
      }
      reset();selected=[h.index];target=h.dest.slice();
      Object.assign(gesture,{action:'fold',legacy:true,kind:h.kind,angle:h.angle,baseTarget:h.dest.slice(),baseScreen:hit.point?.screen||(h.material?scene.projectedMaterialPoint(item,h.material):null),grabMaterial:hit.point?.uv||h.material,pick:h.pick,other:h.other,material:h.material,controls:h.material?hit.controls:undefined});
      gesture.dragHeight=(gesture.baseScreen||hit.point?.screen||hit.edge?.midScreen)?.world[1]||0;
      gesture.start=scene.pointer(e,gesture.dragHeight).world;
      if(h.snapTarget&&gesture.controls){
        const points=gesture.controls.points,anchor=scene.projectedMaterialPoint(item,h.snapTarget);
        if(anchor&&!points.some(p=>Math.hypot(p.uv[0]-h.snapTarget[0],p.uv[1]-h.snapTarget[1])<1e-7))points.push({uv:h.snapTarget,point:anchor.point,screen:anchor});
        snappedIndex=points.findIndex(p=>Math.hypot(p.uv[0]-h.snapTarget[0],p.uv[1]-h.snapTarget[1])<1e-7);
        if(snappedIndex>=0)snapAnchor={uv:h.snapTarget};
      }
      render();return;
    }
    if(isDirect()&&!item.heldFold&&handsControls.support?.id===item.id){
      const hit=hitPaperControl(item,e),uv=hit.point?.uv||hit.edge?.grabUV;
      try{
        const state=item.baseFold||uv&&collapseStart(item,uv,handsControls.support.uv);
        if(state&&uv){const drag=collapseDrag(item,state,uv,{x:e.clientX,y:e.clientY},p=>scene.projectPaperPosition(item,p));Object.assign(gesture,{action:'collapse',state,uv,drag});render();return}
      }catch(error){say(error.message);gesture.action='select';return}
    }
    if(type==='hand'){
      const {controls,point,edge}=hitPaperControl(item,e);
      reset();
      if(point){
        gesture.face=point.face;gesture.kind='corner';gesture.pick=point.point.slice(0,2);gesture.material=point.uv;gesture.controls=controls;
        gesture.baseScreen=point.screen;
        gesture.dragHeight=point.screen.world[1];gesture.start=scene.pointer(e,gesture.dragHeight).world;
        selected=[0];gesture.action='fold';
      }else if(edge){
        const value=edge;
        if(value.crease&&!isDirect()){
          const matches=p=>Math.hypot(p.a[0]-value.a[0],p.a[1]-value.a[1])<1e-7&&Math.hypot(p.b[0]-value.b[0],p.b[1]-value.b[1])<1e-7;
          beginCrease(item,value,controls.edges.filter(p=>p.crease&&matches(p)));
        }else{
          Object.assign(gesture,{action:'fold',face:value.face,sourceEdge:value,controls,kind:'edge',pick:value.points[0].slice(0,2),other:value.points[1].slice(0,2),material:value.grabUV,baseScreen:scene.projectedMaterialPoint(item,value.grabUV)});selected=[0];
          gesture.dragHeight=value.midScreen.world[1];gesture.start=scene.pointer(e,gesture.dragHeight).world;
        }
      }else gesture.action=isDirect()?'select':'orbit';
      render();return;
    }
    const [i,d]=nearestIndex(pts,q,type==='edge');
    gesture.dragHeight=scene.projectedCorner(item,pts[i]).world[1];gesture.start=scene.pointer(e,gesture.dragHeight).world;
    snappedIndex=-1;
    if(type==='multi'&&selected.length&&d>.15){target=q;makePreview()}
    else{selected=type==='multi'?(selected.includes(i)?selected.filter(j=>j!==i):[...selected,i]):[i];target=null;preview=null;err='';gesture.action='fold'}
  }
  render();
};
$('view').onpointermove=e=>{
  if(paperSelection.move(e))return;
  paperSelection?.hover(e);
  if(handsControls.move(e))return;
  if(baseControls.move(e))return;
  if(!gesture)return;const g=gesture;
  if(g.action==='support'){if(Math.hypot(e.clientX-g.x,e.clientY-g.y)>8)g.cancelled=true;return}
  if(e.pointerId===g.pid&&g.action==='press'){
    g.pressScreen={x:e.clientX,y:e.clientY};
    const t=pressSample(g.pressScreen,g.a,g.b,e.pointerType==='touch'?30:20);
    const next=strokePress(g.pressState,g.line,g.pressPrevious,t,.012);g.pressPrevious=t;
    if(next!==g.pressState){
      const faces=heldFaces({...current(),heldFold:next});
      try{ensurePins(current(),faces)}catch(error){say(error.message);return}
      g.pressState=next;candidate=next;preview=faces;paperSound('drag');
    }
    render();return;
  }
  if(e.pointerId===g.pid&&g.locked){
    const screen={x:g.baseScreen.x+e.clientX-g.x-g.surfaceOffset.x,y:g.baseScreen.y+e.clientY-g.y-g.surfaceOffset.y},sign=g.locked.foldSign||Math.sign(g.locked.angle)||1;
    const angle=g.touchMode==='lift'?Math.max(0,Math.min(180,Math.abs(g.locked.angle)+(e.clientY-g.y)*.6)):closestOrbitAngle(a=>scene.projectPaperPosition(current(),handPoint(current(),g.locked,g.source,sign*a)),screen,Math.abs(g.angle),0,180);
    g.angle=sign*angle;g.curl=handCurl(g.locked,g.angle);
    makePreview(g.curl);render();paperSound('drag');return;
  }
  if(g.second&&(e.pointerId===g.pid||e.pointerId===g.second)){
    if(e.pointerId===g.pid){g.lastX=e.clientX;g.lastY=e.clientY}
    else{g.secondX=e.clientX;g.secondY=e.clientY}
    const span=Math.max(1,Math.hypot(g.secondX-g.lastX,g.secondY-g.lastY));scene.zoom(g.span/span);g.span=span;return;
  }
  if(e.pointerId!==g.pid)return;
  if(g.action==='petal'){
    try{const item=current(),pointer={x:e.clientX,y:e.clientY},state={...g.state,angle:180*screenFoldProgress(g.drag,pointer)},faces=petalFaces(item,state);ensurePins(item,faces);g.state=state;g.pointer=pointer;preview=faces;err='';render()}catch(error){preview=null;err=error.message;render()}
    return;
  }
  if(g.action==='collapse'){
    try{
      const pointer={x:e.clientX,y:e.clientY},state=collapseProgress(g.state,g.drag,pointer),faces=baseFaces(current(),state);
      ensurePins(current(),faces);g.state=state;g.pointer=pointer;preview=faces;basePreview=state;err='';render();
    }catch(error){preview=null;basePreview=null;err=error.message;render()}
    return;
  }
  if(g.action==='orbit'){scene.orbit(e.clientX-g.lastX,e.clientY-g.lastY);g.lastX=e.clientX;g.lastY=e.clientY;return}
  if(Math.hypot(e.clientX-g.x,e.clientY-g.y)<4){
    if(isHand()&&g.action==='fold'&&!g.baseTarget){target=null;preview=null;candidate=null;snappedIndex=-1;render()}
    return;
  }
  const w=scene.pointer(e,g.dragHeight||0).world,item=current();if((!w||!g.start)&&g.action!=='crease')return;
  if(g.action==='move'){
    if(!g.changed)remember();item.x=Math.max(-5,Math.min(5,g.origin[0]+w[0]-g.start[0]));item.y=Math.max(-3,Math.min(3,g.origin[1]+w[1]-g.start[1]));g.changed=true;
  }
  if(g.action==='crease'){
    if(!g.side){
      // 同一内部折痕两侧都可见时，用按下位置和首次有效拖动确定活动纸面。
      const down=[g.x-g.edge.midScreen.x,g.y-g.edge.midScreen.y],drag=[e.clientX-g.x,e.clientY-g.y];
      const intent=Math.hypot(...down)>3?down:drag;
      const score=edge=>{
        const delta=[edge.centerScreen.x-edge.midScreen.x,edge.centerScreen.y-edge.midScreen.y],length=Math.hypot(...delta)||1;
        return (delta[0]*intent[0]+delta[1]*intent[1])/length;
      };
      g.edge=g.edgeOptions.reduce((best,edge)=>score(edge)>score(best)?edge:best,g.edge);
      const dx=g.edge.b[0]-g.edge.a[0],dy=g.edge.b[1]-g.edge.a[1];
      g.side=Math.sign(dx*(g.edge.centerUV[1]-g.edge.a[1])-dy*(g.edge.centerUV[0]-g.edge.a[0]));
    }
    const [a,b]=g.edge.screens,dx=b.x-a.x,dy=b.y-a.y,len=Math.hypot(dx,dy);
    const shift=len?((e.clientX-g.x)*(-dy)+(e.clientY-g.y)*dx)/len:0;
    try{
      const angle=g.separating?separationAngle(item,g,e):Math.max(-180,Math.min(180,shift*scene.facingSign()*1.5));
      const safe=safeTurnCrease(g.faces,g.edge,g.side,g.safeAngle||0,angle,paperThickness(item),g.layers,g.spacingVersion);
      if(!validPaperTopology({...item,faces:safe.faces,layers:safe.layers}))throw Error('纸面分区过多，请减少折叠次数');
      preview=safe.faces;previewLayers=safe.layers;g.previewSpacingVersion=safe.layerSpacingVersion;g.safeAngle=safe.angle;g.changedCrease=Math.abs(safe.angle)>1e-6;
      err=safe.blocked?(g.separating?'纸层相互接触，请先展开压在上面的纸瓣。':'纸层相互接触，已停在可折叠的位置'):safe.limited?'已调整到安全位置，请分步继续拖动':g.separating?'正在沿已有折痕分开，松手保持当前角度':'沿已有折痕调整纸瓣，松手保持当前角度';
    }catch(error){err=error.message}
  }
  if(g.action==='fold'){
    target=g.baseTarget?(()=>{const a=local(item,w),b=local(item,g.start);return [g.baseTarget[0]+a[0]-b[0],g.baseTarget[1]+a[1]-b[1]]})():local(item,w);
    if($('foldType').value!=='edge'&&g.kind!=='edge'){
      const controls=isHand()&&g.controls?g.controls.points:null;
      const pts=controls?controls.map(p=>p.point.slice(0,2)):corners(item.faces),radius=e.pointerType==='touch'?24:14;
      const targetScreen=g.baseScreen?{x:g.baseScreen.x+e.clientX-g.x,y:g.baseScreen.y+e.clientY-g.y}:g.baseTarget?scene.projectedCorner(item,target):{x:e.clientX,y:e.clientY};
      const distances=pts.map((p,i)=>{
        if(controls?(g.material?Math.hypot(controls[i].uv[0]-g.material[0],controls[i].uv[1]-g.material[1])<1e-7:Math.hypot(p[0]-g.pick[0],p[1]-g.pick[1])<1e-7):selected.includes(i))return Infinity;
        const screen=controls?(scene.projectedMaterialPoint(item,controls[i].uv)||controls[i].screen):scene.projectedCorner(item,p);
        return screen.visible||i===snappedIndex?Math.hypot(screen.x-targetScreen.x,screen.y-targetScreen.y):Infinity;
      });
      snappedIndex=snapIndex(distances,radius,snappedIndex);
      snapAnchor=snappedIndex>=0?(controls?{uv:controls[snappedIndex].uv}:{point:pts[snappedIndex]}):null;
      if(snappedIndex>=0)target=pts[snappedIndex];
    }
    if(isDirect()&&g.kind==='edge'&&g.sourceEdge&&g.controls){
      g.alignment=null;
      const grab=materialPoint(item.faces,g.material),edges=g.controls.edges.map(edge=>{
        const [a,b]=edge.screens,dx=b.x-a.x,dy=b.y-a.y,t=Math.max(0,Math.min(1,((e.clientX-a.x)*dx+(e.clientY-a.y)*dy)/(dx*dx+dy*dy||1)));
        return {edge,distance:Math.hypot(e.clientX-a.x-t*dx,e.clientY-a.y-t*dy)};
      }).filter(p=>p.distance<18).sort((a,b)=>a.distance-b.distance);
      for(const {edge} of edges){
        const aligned=alignEdges(g.sourceEdge.points[0],g.sourceEdge.points[1],edge.points[0],edge.points[1],grab);
        if(aligned){g.alignment=aligned;g.angle=180*scene.facingSign();g.curl=0;snappedIndex=0;snapAnchor={point:aligned.dest};break}
      }
    }
    if(isHand()&&!g.legacy){
      const span=Math.max(80,...(g.controls?.points||[]).map(p=>Math.hypot(p.screen.x-g.x,p.screen.y-g.y))),travel=Math.hypot(e.clientX-g.x,e.clientY-g.y),t=Math.min(1,travel/(span*.8));
      g.angle=g.manualAngle??scene.facingSign()*(100+80*t*t*(3-2*t));
      if(snappedIndex>=0)g.angle=180*scene.facingSign();
    }
    g.curl=isHand()?(g.baseTarget?adjustedCurl(item.heldFold,target):Math.min(.14,Math.hypot(w[0]-g.start[0],w[1]-g.start[1])*.16)):0;
    if(isDirect()&&!g.manualAngle&&!g.legacy){g.angle=180*scene.facingSign();g.curl=0}
    // 圆弧会让纸尖偏离折叠目标；锁定角点时先收平预览，确保松手保存的纸尖实际贴合目标。
    if(isHand()&&snappedIndex>=0)g.curl=0;
    // 使用按下位置的材料角点偏移，鼠标与触控抓取均不会突然跳到球心。
    if(isHand()&&g.kind==='corner'&&g.material&&g.baseScreen&&snappedIndex<0){
      const screen={x:g.baseScreen.x+e.clientX-g.x,y:g.baseScreen.y+e.clientY-g.y};
      target=solveDragTarget(target,screen,dest=>scene.projectedMaterialPoint(item,g.grabMaterial||g.material,sessionFaces(item,{starts:[g.pick||item.heldFold?.starts[0]],dest,angle:g.angle||180*scene.facingSign(),curl:g.curl,scope:foldScope(item,g.pick||item.heldFold?.starts[0],dest,g.material,g.face,allLayers())})));
    }
    makePreview(g.curl);
    if(isHand()&&!g.legacy&&g.kind==='corner'&&g.material&&g.baseScreen&&snappedIndex<0){
      const actual=preview&&scene.projectedMaterialPoint(item,g.material,preview),screen={x:g.baseScreen.x+e.clientX-g.x,y:g.baseScreen.y+e.clientY-g.y};
      if(!actual||Math.hypot(actual.x-screen.x,actual.y-screen.y)>3){
        g.angle=180*scene.facingSign();target=solveDragTarget(target,screen,dest=>scene.projectedMaterialPoint(item,g.material,sessionFaces(item,{starts:[g.pick],dest,angle:g.angle,curl:g.curl,scope:foldScope(item,g.pick,dest,g.material,g.face,allLayers())})));makePreview(g.curl);
      }
    }
    paperSound('drag');
  }
  render();
};
// 只有有效松手才保存重建参数；指针取消和无效拖动保留操作前的纸形。
function finishGesture(e){
  if(paperSelection.end(e))return;
  if(handsControls.end(e))return;
  if(baseControls.end(e))return;
  const g=gesture;
  if(!g||(e.pointerId!==g.pid&&e.pointerId!==g.second))return;
  const failed=e.type==='pointerup'&&['fold','collapse','petal'].includes(g.action)&&!preview?err:'';
  if(g.action==='support'){
    gesture=null;if(e.type==='pointerup'&&!g.cancelled){handsControls.setSupport(g.uv);touchControls.supportDone()}
    if($('view').hasPointerCapture(e.pointerId))$('view').releasePointerCapture(e.pointerId);render();if(e.type==='pointerup'&&!g.cancelled)say('已设置扶纸点，拖动另一侧');return;
  }
  // 空白缩放松开一指后延续视角操作，不能让遗留触点变成新的纸面抓取。
  if(g.action==='orbit'&&g.second&&e.type==='pointerup'){
    if(e.pointerId===g.pid){g.pid=g.second;g.lastX=g.secondX;g.lastY=g.secondY}
    g.x=g.lastX;g.y=g.lastY;delete g.second;return;
  }
  if(g.action==='petal'){
    if(e.type==='pointerup'&&preview){remember();current().coupledFold=g.state;save()}
    reset();
  }
  if(g.action==='collapse'){
    if(e.type==='pointerup'&&preview&&basePreview){remember();current().baseFold=g.state;save()}
    reset();
  }
  if(g.action==='press'){
    if(e.type==='pointerup'&&candidate){
      const item=current(),next={...structuredClone(item),heldFold:structuredClone(candidate)};
      try{
        if(pressCoverage(next.heldFold,g.line)>=.97){if(isPrecrease())precreaseFold(next,next.heldFold.starts,next.heldFold.dest,next.heldFold.scope);else flattenHeldFold(next);pressMode=false}
        ensurePins(item,heldFaces(next));
        remember();desk.items[desk.items.indexOf(item)]=next;save();
      }catch(error){say(error.message)}
    }
    reset();
  }
  if(isHand()&&g.action==='fold'){
    if(e.type==='pointerup'&&preview&&candidate){remember();current().heldFold=structuredClone(candidate);save()}
    reset();render();
  }
  if(g.action==='crease'){
    if(e.type==='pointerup'&&preview&&g.changedCrease){remember();current().faces=preview;current().layers=previewLayers;if(g.previewSpacingVersion)current().layerSpacingVersion=g.previewSpacingVersion;else delete current().layerSpacingVersion;current().folded=true;save()}
    reset();render();
  }
  if(g.quickPress)pressMode=false;
  if(g.changed)save();gesture=null;if(failed)err=failed;render();if(failed)say(failed);
}
$('view').onpointerup=$('view').onpointercancel=$('view').onlostpointercapture=finishGesture;
$('view').onwheel=e=>{
  if(handsControls.wheel(e))return;
  if(isDirect()&&gesture?.action==='fold'){
    e.preventDefault();const g=gesture,sign=Math.sign(g.angle)||1;
    g.angle=sign*Math.max(0,Math.min(180,Math.abs(g.angle)+e.deltaY*.16));g.manualAngle=g.angle;
    if(g.locked)g.curl=handCurl(g.locked,g.angle);makePreview(g.curl);render();return;
  }
  if(!$('studio').hidden){e.preventDefault();scene.zoom(e.deltaY>0?1.08:.92)}
};
$('view').oncontextmenu=e=>e.preventDefault();
document.addEventListener('keydown',e=>{
  if(e.target.matches('input,textarea,select'))return;
  if(paperSelection?.key(e))return;
  if(handsControls?.key(e)){e.preventDefault();return}
  if(e.key==='Escape'&&gesture){e.preventDefault();finishGesture({type:'pointercancel',pointerId:gesture.pid})}
});
for(const k of ['music','sfx']){
  const refresh=()=>{$(k).textContent=(k==='music'?'♫ 音乐':'♪ 音效')+(sound[k]?' 开':' 关');$(k).setAttribute('aria-pressed',String(sound[k]))};
  $(k).onclick=()=>{sound[k]=!sound[k];localStorage.setItem('gami.'+k,sound[k]?'on':'off');refresh()};refresh();
}
baseControls=createBaseControls({
  getItem:current,getType:()=>$('baseType').value,
  onPreview:(faces,state)=>{preview=faces;basePreview=state;err='';render()},
  onCommit:state=>{
    remember();
    if(state.amount<.0001)delete current().baseFold;else current().baseFold=state;
    save();reset();render();
  },
  onCancel:()=>{reset();render()},
  onStatus:message=>{err=message;render()}
});
function cancelInput(){
  paperSelection?.cancelPending();handsControls?.cancel();baseControls?.cancel();
  const g=gesture;if(g)finishGesture({type:'pointercancel',pointerId:g.pid});
  for(const pid of [g?.pid,g?.second])if(pid!==undefined&&$('view').hasPointerCapture(pid))$('view').releasePointerCapture(pid);
  pressMode=false;
}
addEventListener('blur',cancelInput);
document.addEventListener('visibilitychange',()=>{if(document.hidden)cancelInput()});
addEventListener('orientationchange',cancelInput);
addEventListener('resize',()=>{if(gesture||handsControls?.busy)cancelInput();paperSelection?.cancelPending()});
pairControls=createPairControls({
  getItem:()=>current(),
  onPreview:(result,axis)=>{preview=result.faces;previewLayers=result.layers;separateAxis=axis;render()},
  onCommit:result=>{
    const item=current();remember();item.faces=result.faces;item.layers=result.layers;item.layerSpacingVersion=result.layerSpacingVersion;item.folded=true;
    save();reset();render();
  },
  onCancel:()=>{reset();render()},
  onStatus:message=>{err=message;$('hint').textContent=message;$('hint').title=message;for(const key of ['thickness','thicknessValue'])$(key).disabled=!!gesture||!!pairControls?.busy;$('cancelFold').hidden=!current()?.heldFold&&!preview&&!pairControls?.hasPreview;syncHUD({tool,busy:!!gesture||!!pairControls?.busy,held:!!current()?.heldFold});pairControls?.refresh()}
});
handsControls=createHandsControls({
  getItem:current,getSelection:()=>paperSelection,getAction:e=>touchControls.action(e),enabled:()=>!$('studio').hidden&&isDirect()&&tool==='fold',showHands:points=>handsView.show(points),
  onPreview:faces=>{preview=faces;render()},
  onCommit:(faces,whole,metric,pose)=>{
    const item=current();remember();
    if(whole){
      const {delta,center,angle}=pose,c=Math.cos(angle),s=Math.sin(angle),x=center[0]-center[0]*c+center[1]*s+delta[0],y=center[1]-center[0]*s-center[1]*c+delta[1],cr=Math.cos(item.rot),sr=Math.sin(item.rot);
      const facing=item.flipped?-1:1;item.x+=x*cr+y*facing*sr;item.y+=-x*sr+y*facing*cr;item.rot-=angle*facing;item.elevation=(item.elevation||0)+delta[2]*facing;
    }else{
      item.faces=faces;if(metric)item.gripMetric=metric;item.folded=true;
      delete item.foldHistory;delete item.coupledFold;delete item.heldFold;delete item.baseFold;delete item.layers;delete item.layerSpacingVersion;
    }
    pressMode=false;savedAction();paperSound('drag');
  },
  onCancel:()=>{reset();render()},onStatus:message=>{$('hint').textContent=message;$('hint').title=message}
});
flapSelection=createFlapSelection({getItem:current,enabled:()=>!$('studio').hidden&&isDirect()&&tool==='fold'&&!gesture&&!handsControls?.busy&&!current()?.heldFold&&!current()?.baseFold&&!current()?.coupledFold,onStatus:say});
paperSelection=createSelectionControls({
  isTouch:()=>!!touchControls?.touch,
  getItem:current,enabled:()=>!$('studio').hidden&&isDirect()&&tool==='fold',busy:()=>!!gesture||!!handsControls?.busy,
  onPins:(selection,fix)=>{
    const item=current();if(!item||gesture||handsControls.busy)return;
    try{
      const pins=selection?changePins(item,heldFaces(item),selection,fix):[];
      if(JSON.stringify(pins)===JSON.stringify(item.gripPins||[]))return;
      remember();if(pins.length)item.gripPins=pins;else delete item.gripPins;
      savedAction();say(fix?'已固定选中的点和边':'已解除固定');
    }catch(error){say(error.message)}
  }
});
touchControls=createTouchControls({enabled:()=>!$('studio').hidden&&isDirect()&&tool==='fold',onChange:()=>{cancelInput();render()},onStatus:message=>{$('hint').textContent=message;paperSelection.refresh()}});
scene.setOverlayUpdate(()=>{pairControls?.refresh();paperSelection?.refresh();flapSelection?.refresh();refreshCollapseGuidance()});
initCraneGuide();
hud=initHUD(()=>pairControls?.refresh());
document.addEventListener('pointerdown',unlock,{once:true});document.addEventListener('keydown',unlock,{once:true});home();
