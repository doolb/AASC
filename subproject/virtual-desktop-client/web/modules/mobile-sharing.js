// 邀请只存在于两个端点的内存。插件得到匹配摘要，无权解密。不同邀请的延迟任务通过对象身份隔离。
function setupMobileSharing(){
  const viewer=byId('mobileViewer'),token=byId('mobileToken'),invite=byId('mobileInvite');
  const picture=byId('mobilePicture'),end=byId('mobileEnd'),mute=byId('mobileMute');
  const note=text=>byId('mobileState').textContent=text;
  const hidden=(id,value)=>byId(id).hidden=value;
  let item=null,host=false;
  const hex=bytes=>Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
  const sign=(v,purpose)=>crypto.subtle.sign('HMAC',v.key,new TextEncoder().encode('vd-mobile/1/'+purpose+'/'+v.nonce+'/'+v.id));
  const active=v=>v&&item===v&&ready&&host&&v.socket===socket&&!document.hidden;
  const signal=(v,type,data)=>{if(active(v))send({type:'mobile.'+type,id:v.id,data});};
  const clearToken=()=>{
    hidden('mobileTokenBox',true);token.value='';token.type='password';byId('mobileReveal').textContent='显示邀请';
  };
  function finish(reason,tell=true){
    const v=item;item=null;
    if(v){
      if(tell&&v.socket===socket&&v.id)send({type:'mobile.end',id:v.id});
      clearInterval(v.interval);v.secret='';v.key=v.aes=null;
      if(v.audio)void v.audio.close().catch(()=>{});
    }
    if(document.fullscreenElement===viewer)void document.exitFullscreen().catch(()=>{});
    clearToken();byId('mobileCode').textContent='';byId('mobileCounters').textContent='';
    hidden('mobileConfirm',true);hidden('mobileScene',true);
    picture.width=320;picture.height=180;end.hidden=true;invite.hidden=false;
    mute.textContent='播放手机声音';mute.setAttribute('aria-pressed','true');
    note(reason);
  }
  function reset(){host=false;finish('等待创建邀请',false);viewer.hidden=true;}
  function bind(message){
    host=message.assistanceHost===true;
    viewer.hidden=!host;
    if(!host)return;
    invite.disabled=!window.isSecureContext||!crypto.subtle;
    if(invite.disabled)note('请使用本机回环地址在支持 WebCrypto 的浏览器中接收');
  }
  async function pulse(v){
    if(!active(v))return;
    if(performance.now()-v.ack>8500){finish('未收到接收通道回应');return;}
    if(!v.accepted){signal(v,'pulse');return;}
    const seq=(++v.pulse).toString(16).padStart(8,'0');
    try{signal(v,'pulse',seq+hex(await sign(v,'pulse/'+seq)));}
    catch{if(active(v))finish('续约失败，已停止接收');}
  }
  invite.onclick=async()=>{
    if(item||!ready||!host||document.hidden)return;
    const v=item={id:'',nonce:'',socket,seen:0,pulse:0,frames:0,samples:0,work:0,ack:performance.now(),queue:Promise.resolve()};
    invite.hidden=true;note('正在创建邀请');
    try{
      const seed=crypto.getRandomValues(new Uint8Array(32));
      v.secret='vdm1.'+btoa(String.fromCharCode(...seed)).replaceAll('+','-').replaceAll('/','_').slice(0,43);
      v.key=await crypto.subtle.importKey('raw',seed,{name:'HMAC',hash:'SHA-256'},false,['sign']);
      seed.fill(0);
      const digest=hex(await sign(v,'join'));
      if(!active(v))return;
      v.id=hex(crypto.getRandomValues(new Uint8Array(16)));
      signal(v,'invite',digest);v.interval=setInterval(()=>void pulse(v),2000);
    }catch{if(active(v))finish('创建邀请失败');}
  };
  byId('mobileReveal').onclick=()=>{
    if(!active(item))return;
    token.type=token.type==='password'?'text':'password';
    byId('mobileReveal').textContent=token.type==='password'?'显示邀请':'隐藏邀请';
  };
  byId('mobileCopy').onclick=async()=>{
    const v=item;if(!active(v)||!token.value)return;
    try{await navigator.clipboard.writeText(token.value);if(active(v)&&!v.nonce)note('邀请已复制，请只交给预期的手机使用者');}
    catch{if(active(v)&&!v.nonce)note('浏览器不允许复制，请显示后手动传递');}
  };
  end.onclick=()=>finish('已结束接收');
  document.addEventListener('visibilitychange',()=>{if(item&&document.hidden)finish('页面离开前台，已结束接收');});
  window.addEventListener('pagehide',()=>{if(item)finish('已结束接收');});
  byId('mobileExpand').onclick=async()=>{
    try{if(document.fullscreenElement)await document.exitFullscreen();else await viewer.requestFullscreen();}
    catch{note('浏览器未允许全屏，可在当前窗口继续查看');}
  };
  mute.onclick=async()=>{
    const v=item;if(!active(v)||!v.accepted)return;
    try{
      if(v.audio){const old=v.audio;v.audio=null;await old.close();}
      else{v.audio=new AudioContext();v.next=0;await v.audio.resume();}
      if(!active(v))return;
      mute.textContent=v.audio?'静音':'播放手机声音';mute.setAttribute('aria-pressed',String(!v.audio));
    }catch{if(active(v))note('浏览器未允许播放声音');}
  };
  async function prepare(v,nonce){
    v.nonce=nonce;v.secret='';clearToken();
    const code=(new DataView(await sign(v,'compare')).getUint32(0)%1000000).toString().padStart(6,'0');
    if(!active(v))return;
    byId('mobileCode').textContent=code;hidden('mobileConfirm',false);
    note('请和手机使用者核对数字。不一致请拒绝。');end.textContent='拒绝接收';
  }
  byId('mobileAccept').onclick=async()=>{
    const v=item;if(!active(v)||!v.nonce||v.accepted||v.approving)return;
    v.approving=true;
    try{
      v.aes=await crypto.subtle.importKey('raw',await sign(v,'media'),'AES-GCM',false,['decrypt']);
      const proof=hex(await sign(v,'accept'));if(!active(v))return;
      v.accepted=true;hidden('mobileConfirm',true);hidden('mobileScene',false);
      end.textContent='停止接收';note('等待手机使用者确认系统共享');
      signal(v,'accept',proof);
    }catch{if(active(v))finish('无法创建加密通道');}
  };
  function receive(m){
    const v=item;
    if(!active(v)||!v.id||m.id!==v.id)return false;
    v.ack=performance.now();
    switch(m.type){
      case 'operation.error':finish(m.error==='mobile_busy'?'已有接收者在使用':'邀请无效或已结束',false);break;
      case 'mobile.open':
        if(v.nonce||!v.secret)break;
        token.value=v.secret;hidden('mobileTokenBox',false);end.textContent='取消邀请';end.hidden=false;
        note('请在手机的「共享本机」中输入邀请，等待双方确认');break;
      case 'mobile.pending':
        if(v.nonce||!/^[a-f0-9]{32}$/.test(m.data)){finish('无效申请');break;}
        void prepare(v,m.data).catch(()=>{if(active(v))finish('核对失败');});break;
      case 'mobile.end':finish(m.error==='mobile_timeout'?'接收已超时':'手机已结束共享',false);break;
    }
    return true;
  }
  function play(v,plain){
    if(plain.byteLength%2||plain.byteLength>8192||!plain.byteLength)throw new Error();
    const length=plain.byteLength/2;v.samples+=length;
    const ctx=v.audio;
    if(!ctx||ctx.state!=='running'||v.next>ctx.currentTime+.25)return;
    const samples=new DataView(plain),buffer=ctx.createBuffer(1,length,16000),left=buffer.getChannelData(0);
    for(let i=0;i<length;i++)left[i]=samples.getInt16(i*2,true)/32768;
    const node=ctx.createBufferSource();node.buffer=buffer;node.connect(ctx.destination);
    const start=Math.max(ctx.currentTime+.015,v.next);node.start(start);v.next=start+buffer.duration;
  }
  async function openPacket(v,bytes){
    if(!active(v))return;
    const seq=new DataView(bytes).getUint32(17),kind=new Uint8Array(bytes)[16];
    if(seq!==v.seen+1||kind>2)throw new Error();
    const iv=new Uint8Array(12);new DataView(iv.buffer).setUint32(8,seq);
    const plain=await crypto.subtle.decrypt({name:'AES-GCM',iv,additionalData:bytes.slice(0,21)},v.aes,bytes.slice(21));
    if(!active(v))return;
    v.seen=seq;
    if(kind===0){if(plain.byteLength)throw new Error();return;}
    if(kind===1){
      if(plain.byteLength<4||new DataView(plain).getUint16(0)!==0xffd8)throw new Error();
      const image=await createImageBitmap(new Blob([plain],{type:'image/jpeg'}));
      try{
        if(!active(v))return;
        if(image.width>960||image.height>960)throw new Error();
        if(picture.width!==image.width||picture.height!==image.height){picture.width=image.width;picture.height=image.height;}
        picture.getContext('2d').drawImage(image,0,0);v.frames++;
        note('正在接收手机画面 · '+image.width+' × '+image.height);
      }finally{image.close();}
    }else play(v,plain);
    byId('mobileCounters').textContent='已绘制 '+v.frames+' 帧 · 麦克风 '+(v.samples/16000).toFixed(1)+' 秒';
  }
  function frame(bytes){
    const v=item;
    if(!active(v)||!v.accepted||bytes.byteLength<37||hex(bytes.slice(0,16))!==v.id)return;
    if(bytes.byteLength>524325||v.work>=16){finish('共享数据过多，已结束接收');return;}
    v.work++;
    v.queue=v.queue.then(()=>openPacket(v,bytes)).catch(()=>{
      if(active(v))finish('未通过共享数据验证，已结束接收');
    }).finally(()=>v.work--);
  }
  return {receive,frame,bind,reset};
}
