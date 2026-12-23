// 宿主允许并由本机接待页审批后才出现。按钮依据回读状态变化，不在浏览器保存断开策略。
function setupSessionSecurity(){
  const root=byId('workstationTools'),note=msg=>byId('workstationNote').textContent=msg;
  const buttons=['securityRefresh','securityLock','securityArm','securityMute'].map(byId);
  const [refresh,lock,arm,mute]=buttons;
  let canLock=false,canMute=false,busy=false,state=null,end='';
  const result={locked:'宿主已确认锁定，本次连接已结束',requested:'已发起锁屏，实际状态待宿主核对',
    lock_failed:'系统未接受锁屏',unknown:'无法确认交互会话状态',busy:'请先处理文件、副屏或其他会话占用',
    armed:'断开时将尝试锁屏',disarmed:'已取消断开锁屏',muted:'已临时静音指定输出',already_muted:'宿主原已静音，未改动',
    restored:'原音频输出已恢复',restore_pending:'未确认恢复，请在宿主核对',mute_failed:'音频端点未确认静音',no_output:'未取得播放设备'};
  const confirmText={lock:'立即锁定宿主并结束本次连接？解锁需要宿主本人登录。',arm:'本次连接结束或网络断开时尝试锁定宿主？',
    disarm:'取消本次断开锁屏？',mute:'临时静音宿主的多媒体输出？可能同时影响远程声音。',restore:'恢复本次临时静音的原设备？'};
  function paint(){
    root.hidden=!canLock&&!canMute;
    byId('lockHelp').hidden=lock.hidden=arm.hidden=!canLock;
    byId('muteHelp').hidden=mute.hidden=!canMute;
    refresh.disabled=busy;
    lock.disabled=busy||state?.locked!==false;
    arm.disabled=busy||!state||!state.armed&&state.locked!==false;
    mute.disabled=busy||!state||state.busy||!state.owned&&state.muted!==false;
    arm.textContent=state?.armed?'取消断开锁屏':'本次断开时锁屏';
    mute.textContent=state?.owned?'恢复原输出':'临时静音';
  }
  function reset(){state=null;canLock=canMute=busy=false;end='';root.open=false;note('请刷新宿主状态');paint();}
  function bind(reply){
    reset();canLock=reply.assisted===true&&reply.workstationLock===true;
    canMute=reply.assisted===true&&reply.endpointMute===true;paint();
  }
  async function run(action){
    if(!ready||root.hidden||busy||!socket)return;
    const current=socket;
    if(action!=='status'&&!confirm(confirmText[action]))return;
    if(current!==socket||!ready)return;
    if(action==='lock')release();
    busy=true;paint();note('等待宿主回读…');
    try{
      const reply=await requestConfiguration({type:'security.'+action},'security.current');
      if(current!==socket)return;
      state=JSON.parse(reply.data);
      if(state.outcome==='locked'||state.outcome==='requested')end=result[state.outcome];
      const label=(value,on,off)=>value===true?on:value===false?off:'状态未知';
      note([result[state.outcome],canLock?label(state.locked,'已锁定','未锁定')+' · 断开锁屏'+(state.armed?'开启':'关闭'):'',
        canMute?'默认输出'+label(state.muted,'静音','未静音'):'',state.owned?'断开将尝试恢复原输出':''].filter(Boolean).join('，'));
    }catch{
      if(current===socket){state=null;note('未确认宿主状态，请刷新核对');}
    }finally{if(current===socket){busy=false;paint();}}
  }
  refresh.onclick=()=>run('status');lock.onclick=()=>run('lock');
  arm.onclick=()=>run(state?.armed?'disarm':'arm');
  mute.onclick=()=>run(state?.owned?'restore':'mute');
  return {reset,bind,notice:()=>end};
}
