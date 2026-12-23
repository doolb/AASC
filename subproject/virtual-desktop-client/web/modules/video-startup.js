// 仅对当前播放计时。后台标签页可能拿不到视频帧回调，隐藏期间冻结已有的剩余时间。
function videoStartupClock(now){
  let state='idle',deadline=0,paused=null;
  const time=()=>paused??now();
  const cancel=()=>{state='idle';};
  const start=()=>{state='data';deadline=time()+40000;};
  const data=()=>{if(state==='data'){state='frame';deadline=time()+15000;}};
  const hidden=value=>{
    if(value&&paused===null)paused=now();
    if(!value&&paused!==null){deadline+=now()-paused;paused=null;}
  };
  const check=()=>{
    if(paused!==null||state==='idle'||now()<deadline)return '';
    const waiting=state;cancel();
    return waiting==='data'?'40 秒内未收到视频数据，请检查采集状态和媒体路径后重试':
      '收到视频数据后 15 秒内未出画，请检查解码与播放权限后重试';
  };
  return {start,data,hidden,check,cancel};
}
function setupVideoStartup(){
  const video=byId('video'),clock=videoStartupClock(()=>performance.now());
  let frame=null,poll=null,epoch=0,loaded=null;
  const visibility=()=>clock.hidden(document.hidden);
  document.addEventListener('visibilitychange',visibility);
  const cancel=()=>{
    epoch++;clock.cancel();clearInterval(poll);poll=null;
    if(frame!==null)video.cancelVideoFrameCallback?.(frame);
    if(loaded)video.removeEventListener('loadeddata',loaded);
    frame=loaded=null;
  };
  const begin=()=>{
    cancel();visibility();clock.start();
    const token=epoch;
    const done=()=>{if(token===epoch)cancel();};
    if(video.requestVideoFrameCallback)frame=video.requestVideoFrameCallback(done);
    else{loaded=done;video.addEventListener('loadeddata',loaded,{once:true});}
    poll=setInterval(()=>{
      if(token!==epoch)return;
      const reason=clock.check();if(!reason)return;
      release();send(rtc?{type:'rtc.stop',id:rtcId}:{type:'video.stop'});
      nativeVideo=false;resetVideo();byId('audio').disabled=!ready;status(reason);
    },250);
  };
  return {begin,cancel,data:clock.data};
}
