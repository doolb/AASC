// 本次临时副屏使用会话命令。请求尺寸不覆盖宿主持久配置，也不作为实际显示结果。
function setupSessionDisplay(){
  const tools=byId('displayTools'),list=byId('displayOutputs');
  const width=byId('displayWidth'),height=byId('displayHeight'),note=s=>byId('displayNote').textContent=s;
  let known=false,target='',busy=false,uncertain=false,available=false;
  const messages={unsupported:'宿主未提供虚拟显示服务',access_denied:'没有显示权限',monitor_busy:'另一连接正在控制显示器',
    media_busy:'请先结束当前视频',transfer_busy:'请先暂停未完成的文件',monitor_last_output:'缺少其他可用显示器，保留当前拓扑',
    vendor_monitor_exists:'已存在原厂虚拟屏，不能追加',monitor_ownership_conflict:'副屏归属发生变化，已保留现场',
    monitor_restore_pending:'恢复未确认，请核对宿主当前显示',monitor_mode_unconfirmed:'驱动未实际应用尺寸',
    invalid_monitor_size:'尺寸不在许可范围',display_topology_changing:'显示器正在切换，请稍后重查'};
  const valid=(w,h)=>Number.isInteger(w)&&Number.isInteger(h)&&w>=640&&h>=480&&w<=7680&&h<=4320&&!(w%2||h%2);
  function paint(){
    byId('displayRefresh').disabled=busy;
    byId('displayMode').disabled=byId('displayEnd').disabled=busy||!known||!target;
    byId('displayAdd').disabled=busy||!known||!!target||!available;
    width.disabled=height.disabled=byId('displaySwap').disabled=busy;
  }
  function reset(){
    target='';busy=uncertain=known=available=false;
    list.replaceChildren();width.value='1920';height.value='1080';
    tools.open=false;tools.hidden=true;note('请刷新实际显示器');paint();
  }
  function bind(caps){reset();tools.hidden=caps.sessionDisplay!==true;}
  function render(reply,type,w,h){
    const state=JSON.parse(reply.data||'{}');
    if(!state.supported||!Array.isArray(state.outputs)||state.outputs.length>128)throw new Error('unsupported');
    const next=reply.displayTarget||'';
    const mine=state.outputs.filter(o=>next&&o.owned===true&&o.target===next&&o.vendorMonitor===true);
    if((next&&mine.length!==1)||(type==='mode'&&target!==next))throw new Error('monitor_ownership_conflict');
    if((type==='add'||type==='mode')&&(!mine[0]?.valid||mine[0].width!==w||mine[0].height!==h))
      throw new Error('monitor_mode_unconfirmed');
    if(type==='end'&&next)throw new Error('monitor_restore_pending');
    target=next;
    available=!reply.displayBusy&&state.outputs.some(o=>o.valid&&!o.vendorMonitor)&&!state.outputs.some(o=>o.vendorMonitor);
    list.replaceChildren(...state.outputs.map(o=>{
      const row=document.createElement('li'),me=!!target&&o.target===target;
      row.textContent=(me?'本次副屏':String(o.name||o.source||'显示器').slice(0,96))+' · '+
        (o.valid?o.width+'×'+o.height+(o.refreshRate?' · '+o.refreshRate+' Hz':''):'未启用')+(o.vendorMonitor?' · 原厂':'');
      return row;
    }));
    known=true;uncertain=false;
    note(reply.displayBusy?messages.monitor_busy:target?'本次副屏已启用，以列表实际尺寸为准':
      available?'可创建临时副屏':'没有可安全新增的副屏位置');
  }
  async function action(type,confirmed=false){
    if(!ready||busy||tools.hidden||!socket)return false;
    const old=socket,w=Number(width.value),h=Number(height.value);
    const requireSize=type==='add'||type==='mode',change=type!=='status';
    if(change&&(!known||(type==='add'?!available:!target)))return false;
    if(requireSize&&!valid(w,h)){note('请输入偶数宽高，宽 640–7680，高 480–4320');return false;}
    if(change&&(nativePlayerActive||nativeHandoff)){note('请先关闭原生播放窗口');return false;}
    const effects=[nativeVideo||rtc?'停止本次视频':'',fileTransfers.busy()?'暂停文件传输':''].filter(Boolean);
    const verb=type==='end'?'结束并回收本次副屏':(type==='mode'?'调整本次副屏至 ':'创建临时副屏 ')+w+'×'+h;
    if(change&&!confirmed&&!confirm([verb,...effects].join('，')+'。继续吗？'))return false;
    busy=true;paint();note('正在等待宿主确认…');
    try{
      if(change){
        if(!await fileTransfers.beforeVideo(true)||old!==socket)throw new Error('transfer_busy');
        if(nativeVideo||rtc){byId('videoStop').click();await requestConfiguration({type:'session.ping'},'session.pong');}
        if(old!==socket||!ready||fileTransfers.busy())return false;
        release();
        uncertain=true;
      }
      const reply=await requestConfiguration({type:'monitor.session.'+type,target:target||undefined,
        width:requireSize?w:0,height:requireSize?h:0},'monitor.session.current',20000);
      if(old!==socket)return false;
      render(reply,type,w,h);
      if(type==='end')note('本次副屏已回收，列表已刷新');
      return true;
    }catch(e){
      if(old===socket){known=false;list.replaceChildren();note((messages[e.message]||'宿主未确认显示状态')+'，请刷新后核对');}
      return false;
    }finally{if(old===socket){busy=false;paint();}}
  }
  byId('displaySwap').onclick=()=>{[width.value,height.value]=[height.value,width.value];};
  for(const [button,type] of [['Refresh','status'],['Add','add'],['Mode','mode'],['End','end']])
    byId('display'+button).onclick=()=>action(type);
  return {reset,bind,active:()=>!!target,current:()=>target,changing:()=>busy,blocked:()=>busy||uncertain||!!target&&!known,finish:()=>action('end',true)};
}
