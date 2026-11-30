// 触屏只选择动作，实际抓取仍进入同一套材料约束与保存事务。
export function createTouchControls({enabled,onChange,onStatus}){
  const $=id=>document.getElementById(id),bar=$('touchTools');
  let touch=matchMedia('(pointer:coarse)').matches,kind='move',whole=false;
  installTouchButtons();
  const hints={open:'拖纸角或边沿已有折痕展开 · 松手保持',free:'自由拉动已有折痕 · 第二指可独立扶纸 · 新折线请切回折叠',move:'单指拖纸 · 多选后可整组移动 · 空白双指缩放',lift:'上下拖动抬放 · 待压折形沿折轴翻动',rotate:'左右拖动转纸 · 固定点需先解除',support:'轻点纸面指定扶点，再拖动另一侧',press:'沿待压折线滑动抹压'};
  function refresh(){
    bar.hidden=!enabled();$('touchAction').value=kind;$('touchWhole').setAttribute('aria-pressed',String(whole));
    $('studio').classList.toggle('touchInput',touch);
  }
  function change(next,nextWhole){onChange();kind=next;whole=nextWhole;refresh();onStatus(hints[kind])}
  $('touchAction').onchange=e=>{const next=e.target.value;change(next,next==='rotate'||(!['support','press','open'].includes(next)&&whole))};
  $('touchWhole').onclick=()=>change(['rotate','press','support','open'].includes(kind)?'move':kind,!whole);
  document.addEventListener('pointerdown',e=>{if(!['touch','mouse','pen'].includes(e.pointerType))return;const next=e.pointerType!=='mouse';if(next!==touch){touch=next;refresh()}},true);
  return {
    setAction(next){change(next,next==='rotate')},
    get touch(){return touch},get hint(){return !touch&&kind==='move'?'拖角或边对齐 · 松手后压平 · 右键空白环视':hints[kind]},refresh,
    action(e){return enabled()?{kind,whole}: {kind:'move',whole:false}},
    reset(){kind='move';whole=false;refresh()},
    supportDone(){kind='move';whole=false;refresh()}
  };
}

// 游戏画布取消触控后，部分浏览器不再为紧随的按钮轻点合成 click。
// 按有效松手执行按钮原有动作，同时丢弃随后可能出现的兼容 click，避免切换两次。
function installTouchButtons(){
  const pending=new Map(),button=e=>e.target.closest?.('button');
  let lastPointer='mouse',suppressClick=false;
  document.addEventListener('pointerdown',e=>{
    lastPointer=e.pointerType;suppressClick=false;
    if(e.pointerType!=='touch')return;
    for(const tap of pending.values())tap.cancelled=true;
    const target=button(e);if(target&&!target.disabled)pending.set(e.pointerId,{target,x:e.clientX,y:e.clientY,cancelled:pending.size>0});
  },true);
  document.addEventListener('pointermove',e=>{const tap=pending.get(e.pointerId);if(tap&&Math.hypot(e.clientX-tap.x,e.clientY-tap.y)>8)tap.cancelled=true},true);
  document.addEventListener('pointercancel',e=>pending.delete(e.pointerId),true);
  document.addEventListener('pointerup',e=>{
    const tap=pending.get(e.pointerId);if(!tap)return;pending.delete(e.pointerId);
    const hit=document.elementFromPoint(e.clientX,e.clientY)?.closest('button');
    if(tap.cancelled||tap.target.disabled||hit!==tap.target)return;
    // 必须在执行动作前记录本次触控；材料求解可能同步阻塞数秒，不能靠时间窗口去重。
    suppressClick=true;tap.target.click();
  },true);
  document.addEventListener('click',e=>{
    // 原按钮在动作后可能禁用或消失，兼容点击会被浏览器投到相邻按钮，不能只按原目标去重。
    if(!button(e)||!e.isTrusted||e.detail===0||lastPointer!=='touch'||!suppressClick)return;
    suppressClick=false;e.preventDefault();e.stopImmediatePropagation();
  },true);
  // 新的指针或键盘输入开始独立操作；程序click和辅助激活不消费触屏兼容点击标记。
  document.addEventListener('keydown',()=>{suppressClick=false},true);
  const clear=()=>pending.clear();addEventListener('blur',clear);addEventListener('orientationchange',clear);document.addEventListener('visibilitychange',()=>{if(document.hidden)clear()});
}
