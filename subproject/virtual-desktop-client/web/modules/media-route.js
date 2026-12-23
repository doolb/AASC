// 只通过已认证连接为本次 WebRTC 申请凭据。既不缓存到设备，也不向宿主提交客户端自选的 TURN 服务。
function setupMediaRoute(){
  const choice=byId('mediaRouteChoice'),apply=byId('mediaRouteApply');
  const note=text=>{byId('mediaRouteNote').textContent=text;};
  const names={direct:'直达',udp:'TURN / UDP',tcp:'TURN / TCP'};
  let enabled=false,tcp=false,pending=null,seq=0,mode='direct',auto=false,attempt=0,lastSwitch=-Infinity;
  let phaseTimer=null,lastUpdate=0,lastDisplayed=0,displayed=0,callback=null,started=0,wasConnected=false;
  // 每一阶段独占自己的时限，迟到的回调不能提前结束下一阶段，更不能停止新的连接。
  const clearPhase=()=>{clearTimeout(phaseTimer);phaseTimer=null;};
  const waitFor=(current,ms,progress,reason,retry=false)=>{
    clearPhase();status(progress);note(progress);
    const timer=phaseTimer=setTimeout(()=>{
      if(current===rtc&&timer===phaseTimer)failed(current,reason,retry);
    },ms);
  };
  const clearFrame=()=>{
    if(callback!==null)byId('video').cancelVideoFrameCallback?.(callback);
    callback=null;displayed=lastDisplayed=lastUpdate=0;clearPhase();
  };
  const cancel=()=>{
    attempt++;clearFrame();apply.disabled=true;note('视频已停止，下次开始时应用选路');
    if(pending){clearTimeout(pending.timer);pending.reject(new Error('已取消选路'));pending=null;}
  };
  const reset=()=>{
    cancel();enabled=tcp=auto=wasConnected=false;lastSwitch=-Infinity;mode=choice.value='direct';
    byId('mediaRoute').hidden=true;note('新连接默认直达');
  };
  const bind=m=>{
    reset();enabled=m.mediaTurn===true&&m.webrtc===true;tcp=enabled&&m.mediaTurnTcp===true;
    choice.querySelector('option[value="tcp"]').disabled=!tcp;
    byId('mediaRoute').hidden=!enabled;
  };
  const receive=m=>{
    if(!String(m.id||'').startsWith('relay-'))return false;
    if(!pending||m.id!==pending.id)return true;
    const item=pending;pending=null;clearTimeout(item.timer);
    if(m.type!=='rtc.turn.ready'){
      item.reject(new Error(m.error==='turn_frequent'?'同一路径至少间隔 10 秒再申请':'中转授权不可用，请检查权限和有效期'));return true;
    }
    try{
      const info=JSON.parse(m.data);
      if(!/^turn:[a-z\d.-]+:\d{1,5}\?transport=(udp|tcp)$/i.test(info.urls)||!info.urls.endsWith('='+item.kind)||
        !/^[a-f0-9]{32}$/.test(info.ticket)||!(/^\d+:[0-9a-f]{32}$/.test(info.username))||
        !/^[a-z0-9+/]{27}=$/i.test(info.credential)||!Number.isSafeInteger(info.expiresAt)||
        info.expiresAt<=Date.now()/1000||String(info.expiresAt)!==info.username.split(':')[0])throw new Error();
      item.resolve(info);
    }catch{item.reject(new Error('中转参数无效或已经过期'));}
    return true;
  };
  const reserve=kind=>new Promise((resolve,reject)=>{
    if(!enabled||!ready||kind==='tcp'&&!tcp){reject(new Error('宿主未授权所选中转方式'));return;}
    const id='relay-'+(++seq);
    const timer=setTimeout(()=>{if(pending?.id===id){pending=null;reject(new Error('申请中转凭据超时'));}},8000);
    pending={resolve,reject,id,kind,timer};send({type:'rtc.turn',id,kind});
  });
  const run=async(kind,automatic)=>{
    if(pending||!ready)return;
    let epoch=++attempt,negotiating=false;
    const old=rtc;
    byId('videoStart').disabled=true;byId('videoStop').disabled=false;apply.disabled=true;
    try{
      if(kind!=='direct'){note('正在申请 '+names[kind]);status('正在申请 '+names[kind]);}
      const info=kind==='direct'?null:await reserve(kind);
      if(!ready||attempt!==epoch||rtc!==old)return;
      if(old){release();requestVideoStop();}
      resetVideo();epoch=attempt;negotiating=true;
      clearFrame();started=performance.now();mode=kind;auto=automatic;wasConnected=false;
      // resetVideo 解除了上一轮按钮锁，需在首次异步等待前恢复本次可取消状态。
      byId('videoStart').disabled=true;byId('videoStop').disabled=false;
      await startRtc(info);
    }catch(error){
      if(epoch!==attempt)return;
      if(rtc&&rtc!==old){failed(rtc,'浏览器无法启动 WebRTC，请重试',false);return;}
      byId('videoStart').disabled=!!rtc;byId('videoStop').disabled=!rtc;apply.disabled=!rtc;
      const detail=negotiating?'浏览器无法启动 WebRTC，请重试':error.message;
      note(detail);status(detail);
    }
  };
  const begin=()=>run(choice.value==='auto'?'direct':choice.value,choice.value==='auto');
  const failed=(current,why,canRetry=true)=>{
    if(current!==rtc)return;
    const fallback=canRetry&&auto&&!wasConnected&&rtcRemoteReady&&(mode==='direct'?'udp':mode==='udp'&&tcp?'tcp':null);
    release();requestVideoStop();resetVideo();nativeVideo=false;
    if(!fallback){byId('audio').disabled=!ready;note(why);status(why);return;}
    status(names[mode]+' 未连通，回退至 '+names[fallback]);void run(fallback,true);
  };
  const preparing=current=>waitFor(current,10000,'正在准备 WebRTC · '+names[mode],'WebRTC 本地准备超时，请重试');
  const offered=current=>waitFor(current,30000,'等待宿主视频协商应答 · '+names[mode],'未收到宿主视频协商应答，请重试');
  const answered=current=>{
    if(current!==rtc||wasConnected)return;
    waitFor(current,auto?8500:24500,'已收到宿主应答，正在建立 ICE 和 DTLS · '+names[mode],
      'WebRTC 已收到应答，ICE 或 DTLS 未能连通',true);
  };
  const connected=current=>{
    if(current!==rtc||wasConnected)return false;
    clearPhase();wasConnected=true;apply.disabled=!enabled;
    const video=byId('video');
    note('已连接，等待选中候选对与首帧');
    const frame=()=>{
      if(current!==rtc)return;
      if(++displayed===1)note('首帧 '+Math.round(performance.now()-started)+' ms，等待选路统计');
      callback=video.requestVideoFrameCallback(frame);
    };
    if(video.requestVideoFrameCallback)callback=video.requestVideoFrameCallback(frame);
    return true;
  };
  const metrics=(stats,pair,parts)=>{
    const local=stats.get(pair?.localCandidateId),remote=stats.get(pair?.remoteCandidateId);
    const relayed=local?.candidateType==='relay'||remote?.candidateType==='relay';
    const type=relayed?'TURN / '+(local?.relayProtocol||remote?.relayProtocol||'未知').toUpperCase():
      local?.candidateType&&remote?.candidateType?'直达':'未知';
    const ip=remote?.address||'';
    const family=ip.includes(':')&&!/^::ffff:\d+\./i.test(ip)?'IPv6':/^(?:\:\:ffff:)?(?:\d+\.){3}\d+$/i.test(ip)?'IPv4':'';
    const route=type+(family?' · '+family:'');
    const now=performance.now();
    byId('transportStatus').textContent='当前：WebRTC · '+route;
    if(lastUpdate&&callback!==null)parts.push('画面回调 '+((displayed-lastDisplayed)*1000/(now-lastUpdate)).toFixed(1)+' fps');
    lastUpdate=now;lastDisplayed=displayed;
    if(enabled&&!pending)note('实际媒体路径 '+route+'，更改选项后重连视频生效');
  };
  choice.onchange=()=>note('只影响本次连接的 WebRTC 视频，重连设备恢复直达');
  apply.onclick=()=>{
    if(!rtc||pending||!enabled)return;
    if(performance.now()-lastSwitch<10000){note('两次切换请至少间隔 10 秒');return;}
    if(!confirm('将释放输入并重连本次视频，继续吗？'))return;
    lastSwitch=performance.now();void begin();
  };
  return {begin,reset,bind,receive,failed,preparing,offered,connected,answered,cancel,metrics,busy:()=>!!pending||!!rtc};
}
