// 只用本次认证的插件连接，文件对象、任务密钥、下载内容均不进入持久存储。
const setupFiles=()=>{
  const hint=text=>{byId('fileHint').textContent=text;};
  const jobs=[],waiting=new Map(),chunk=65536,max=256*1024*1024;
  let read=false,write=false,limit=0,generation=0,sequence=0,running=null;
  const errors={
    access_denied:'文件权限失效，请重新授权',file_name:'文件名不符合宿主要求',file_size:'文件过大',
    file_exists:'已有同名文件，请改名重试',file_space:'宿主空间不足',file_quota:'接收目录已达限额',
    file_path:'宿主目录不可访问',file_changed:'文件已改变，请刷新后重试',file_missing:'文件或任务不存在',
    file_hash:'内容摘要不一致',file_permission:'宿主目录权限不足',file_slots:'待处理任务过多',
    transfer_busy:'已有任务运行，请先暂停',media_busy:'请先停止本次视频或副屏操作'
  };
  const valid=item=>item&&Number.isSafeInteger(item.size)&&item.size>=0&&item.size<=limit&&
    typeof item.name==='string'&&item.name.length>0&&item.name.length<=128&&item.name===item.name.normalize()&&
    item.name.trim()===item.name&&!/^[.]|[.]$|[\u0000-\u001f<>:"/\\|?*\p{Cf}]/u.test(item.name)&&
    new TextEncoder().encode(item.name).length<=220;
  const request=(type,extra={})=>new Promise((resolve,reject)=>{
    if(!ready||socket?.readyState!==WebSocket.OPEN){reject(new Error('连接已关闭'));return;}
    const id='file-'+generation+'-'+(++sequence);
    const timer=setTimeout(()=>{waiting.delete(id);reject(new Error('等待确认超时，请断开后核对目标再试'));},20000);
    waiting.set(id,{resolve,reject,timer});
    try{send({type,id,...extra});}catch(error){waiting.delete(id);clearTimeout(timer);reject(error);}
  });
  const receive=message=>{
    if(!['file.result','file.error','operation.error'].includes(message.type)||!String(message.id||'').startsWith('file-'))return false;
    const waiter=waiting.get(message.id);
    if(!waiter)return true;
    waiting.delete(message.id);clearTimeout(waiter.timer);
    if(message.type==='file.result')waiter.resolve(message);
    else waiter.reject(new Error(errors[message.error]||'宿主未能完成文件操作，请检查权限和可用空间'));
    return true;
  };
  const button=(name,action)=>{
    const element=document.createElement('button');element.textContent=name;
    element.addEventListener('click',action);return element;
  };
  const prepare=async()=>{
    const session=generation;
    if(!ready)return false;
    if(nativePlayerActive||nativeHandoff){hint('请结束原生播放器后重试');return false;}
    if(sessionDisplay.blocked()){hint('副屏状态未确认，请先刷新显示器');return false;}
    const expected=sessionDisplay.current();
    const effects=[nativeVideo||rtc?'停止本次视频':'',sessionDisplay.active()?'结束并回收临时副屏':'',running?'加入等待队列':''].filter(Boolean);
    if(effects.length&&!confirm('开始传输将'+effects.join('、')+'。继续吗？'))return false;
    if(nativeVideo||rtc){
      byId('videoStop').click();
      try{await requestConfiguration({type:'session.ping'},'session.pong');}
      catch{hint('视频停止未确认，已保留文件任务');return false;}
    }
    if(session!==generation||!ready||sessionDisplay.blocked()||expected!==sessionDisplay.current())return false;
    if(sessionDisplay.active()&&!await sessionDisplay.finish()){hint('副屏未确认回收，已保留文件任务');return false;}
    return session===generation&&ready&&!sessionDisplay.blocked()&&!sessionDisplay.active()&&!nativeVideo&&!rtc;
  };
  const busy=()=>jobs.some(j=>!j.done&&j.state!=='已暂停');
  const beforeVideo=async(confirmed=false)=>{
    if(!busy())return true;
    if(!confirmed&&!confirm('开始视频会暂停文件传输，继续吗？'))return false;
    const session=generation;
    for(const job of jobs)if(!job.done&&!job.saving)pause(job);
    for(let i=0;busy()&&i<200&&generation===session;i++)await new Promise(resolve=>setTimeout(resolve,50));
    if(busy()||generation!==session){hint('文件暂停未确认，未开始视频');return false;}
    return ready;
  };
  const filter=byId('fileFilter');
  // 成功分类只认最终摘要和方向，避免将暂停、校验中或失败误算为已发送/已接收。
  const group=job=>!job.done?'active':!job.hash?'other':job.upload?'sent':'received';
  const renderFilter=()=>{
    const selected=filter.value;
    for(const job of jobs)job.card.hidden=selected!=='all'&&group(job)!==selected;
    byId('fileEmpty').hidden=filter.disabled||jobs.some(job=>!job.card.hidden);
  };
  filter.addEventListener('change',renderFilter);
  byId('fileHome').addEventListener('click',()=>{
    if(!ready||!(read||write))return;
    tools(true);selectTool('device');
    byId('fileTools').open=true;
    byId('fileTools').scrollIntoView({block:'start'});
  });
  const refresh=job=>{
    if(job.session!==generation)return;
    job.label.textContent=job.item.name+' · '+job.state+' · '+job.offset.toLocaleString()+' / '+job.item.size.toLocaleString()+' B'+(job.error?' · '+job.error:'');
    job.card.dataset.state=job.state;
    // 只在新增或跨类别时重新筛选，分块进度刷新无需遍历整个历史。
    if(job.card.dataset.group!==group(job)){
      job.card.dataset.group=group(job);renderFilter();
    }
    job.progress.value=job.item.size?job.offset/job.item.size:job.hash?1:0;
    job.hashLabel.textContent=job.hash?'SHA-256 '+job.hash:'';
    job.toggle.textContent=job.paused?'继续':'暂停';
    job.toggle.disabled=job.stopping||job.saving;
    job.cancel.disabled=job.stopping||job.saving;
    job.toggle.hidden=job.cancel.hidden=job.done;
    job.save.hidden=!job.blob;
    byId('fileClear').disabled=!jobs.some(j=>j.done);
  };
  const pause=job=>{
    job.paused=true;
    if(running!==job)job.state='已暂停';
    refresh(job);
  };
  const cancel=async job=>{
    if(job.done||job.saving)return;
    job.stopping=true;refresh(job);
    if(running===job)return;
    if(job.id)try{await request('file.cancel',{transfer:job.id});}catch{job.error='清理未确认，断开后由宿主回收';}
    finish(job,'已取消');
  };
  const finish=(job,state,error='')=>{
    if(job.session!==generation)return;
    job.state=state;job.done=true;job.source=null;job.blocks=[];
    job.error=error||job.error;job.digest=null;
    refresh(job);hint(job.item.name+' · '+state+(job.error?' · '+job.error:''));
  };
  const acknowledge=(job,reply,expected)=>{
    const entry=reply.file;
    if(!entry||entry.name!==job.item.name||entry.size!==job.item.size||entry.offset!==expected||
       !/^[a-f0-9]{32}$/.test(entry.transfer)||job.id&&entry.transfer!==job.id)throw new Error('文件确认与任务不一致');
    job.id=entry.transfer;
  };
  const encode=bytes=>{
    let value='';
    for(let i=0;i<bytes.length;i+=8192)value+=String.fromCharCode(...bytes.subarray(i,i+8192));
    return btoa(value);
  };
  const process=async job=>{
    const check=()=>{if(job.session!==generation||job.stopping)throw new Error('任务已取消');};
    const params=()=>({transfer:job.id,fileOffset:job.offset});
    try{
      job.state=job.upload?'发送中':'接收中';refresh(job);
      const start=job.id?await request('file.resume',params()):await request(job.upload?'file.put':'file.get',{
        fileName:job.item.name,fileSize:job.item.size,fileStamp:job.item.stamp||0
      });
      acknowledge(job,start,job.offset);
      while(job.offset<job.item.size&&!job.paused){
        check();
        let bytes,reply;
        const count=Math.min(chunk,job.item.size-job.offset);
        if(job.upload){
          bytes=new Uint8Array(await job.source.slice(job.offset,job.offset+count).arrayBuffer());
          check();if(bytes.length!==count)throw new Error('源文件长度已改变');
          reply=await request('file.write',{...params(),data:encode(bytes)});
        }else{
          reply=await request('file.read',params());
          if(typeof reply.data!=='string'||reply.data.length>87384)throw new Error('下载块过大');
          const raw=atob(reply.data);
          if(!raw.length||raw.length>count)throw new Error('下载块长度不符');
          bytes=Uint8Array.from(raw,c=>c.charCodeAt(0));
        }
        check();acknowledge(job,reply,job.offset+bytes.length);
        job.digest.add(bytes);job.offset+=bytes.length;
        if(!job.upload)job.blocks.push(bytes);
        if(performance.now()-job.last>150){refresh(job);job.last=performance.now();}
      }
      check();
      if(job.paused){
        acknowledge(job,await request('file.pause',params()),job.offset);check();
        job.state=job.paused?'已暂停':'等待中';refresh(job);return;
      }
      job.saving=true;job.state='核对中';refresh(job);
      const hash=job.digest.finish();
      const result=await request('file.finish',{...params(),fileHash:hash});
      check();acknowledge(job,result,job.offset);
      if(result.file.sha256!==hash)throw new Error('文件摘要不一致');
      job.hash=hash;
      if(!job.upload)job.blob=new Blob(job.blocks,{type:'application/octet-stream'});
      finish(job,job.upload?'已发送':'已接收，待保存');
    }catch(error){
      if(generation!==job.session)return;
      if(job.id)try{await request('file.cancel',{transfer:job.id});}catch{/* 完成失败时服务端可能已经释放。 */}
      finish(job,job.stopping?'已取消':'失败',job.stopping?'':error.message);
    }finally{
      if(running===job){running=null;queueMicrotask(pump);}
    }
  };
  const pump=()=>{
    if(running||!ready)return;
    const next=jobs.find(j=>!j.paused&&!j.done&&!j.stopping);
    if(next){running=next;void process(next);}
  };
  const add=(item,source)=>{
    if(!valid(item)){hint('名称无效或大小超限，请重新选择');return;}
    if(jobs.length>=100||jobs.filter(j=>!j.done).length>=8){hint('任务过多，请先取消或清除记录');return;}
    const reserved=jobs.reduce((total,j)=>total+(!j.upload&&(!j.done||j.blob)?j.item.size:0),0);
    if(!source&&reserved+item.size>max){hint('浏览器下载缓存已满，请先保存并清除记录');return;}
    const job={session:generation,item,source,upload:!!source,offset:0,hash:'',blocks:[],state:'等待中',
      digest:new FileDigest(),last:0,card:document.createElement('article'),label:document.createElement('p'),
      progress:document.createElement('progress'),hashLabel:document.createElement('small')};
    job.progress.max=1;job.progress.setAttribute('aria-label',item.name);
    job.toggle=button('暂停',async()=>{
      if(!job.paused){pause(job);return;}
      if(!await prepare()||job.session!==generation||job.done)return;
      job.paused=false;job.state='等待中';refresh(job);pump();
    });
    job.cancel=button('取消此项',()=>void cancel(job));
    job.save=button('另存到本机',()=>{
      if(!job.blob||job.session!==generation)return;
      const link=document.createElement('a');
      link.href=URL.createObjectURL(job.blob);link.download=item.name;link.rel='noopener';
      link.click();setTimeout(()=>URL.revokeObjectURL(link.href),30000);
      job.state='已交给浏览器，写盘结果请查看下载列表';refresh(job);
    });
    job.card.append(job.label,job.progress,job.hashLabel,document.createElement('br'),job.toggle,job.cancel,job.save);
    jobs.push(job);byId('fileHistory').prepend(job.card);refresh(job);pump();
  };
  byId('fileUpload').addEventListener('click',()=>{
    if(!write||!ready)return;
    const input=byId('fileSource');input.value='';input.dataset.session=String(generation);input.click();
  });
  byId('fileSource').addEventListener('cancel',()=>hint('已取消选择，可重新指定文件'));
  byId('fileSource').addEventListener('change',async event=>{
    const input=event.currentTarget,files=Array.from(input.files);input.value='';
    if(!write||input.dataset.session!==String(generation)||!files.length)return;
    if(files.length+jobs.filter(j=>!j.done).length>8){hint('未完成任务总计最多 8 项');return;}
    if(!await prepare()||input.dataset.session!==String(generation))return;
    for(const file of files)add({name:file.name,size:file.size},file);
  });
  byId('fileList').addEventListener('click',async()=>{
    if(!ready||!read)return;
    const session=generation,target=byId('fileOutbox');
    target.replaceChildren();byId('fileList').disabled=true;
    try{
      const list=(await request('file.list')).fileEntries;
      if(session!==generation)return;
      if(!Array.isArray(list)||list.length>128||!list.every(item=>valid(item)&&Number.isSafeInteger(item.stamp)))throw new Error('列表无效');
      hint(list.length?'校验后请点击另存到本机':'暂无待接收文件');
      target.replaceChildren(...list.map(item=>button('接收 '+item.name+' · '+item.size.toLocaleString()+' B',async()=>{
        if(session===generation&&read&&await prepare()&&session===generation)add(item,null);
      })));
    }catch(error){if(session===generation)hint(error.message);}
    finally{if(session===generation)byId('fileList').disabled=!read;}
  });
  byId('fileClear').addEventListener('click',()=>{
    if(jobs.some(j=>j.blob)&&!confirm('清除后无法再保存本页缓存，已下载文件不受影响。继续吗？'))return;
    for(let i=jobs.length-1;i>=0;i--)if(jobs[i].done){jobs[i].card.remove();jobs[i].blob=null;jobs.splice(i,1);}
    byId('fileClear').disabled=true;renderFilter();
    hint('已清除已结束记录，源文件和已保存文件保持不变');
  });
  const reset=()=>{
    generation++;running=null;read=write=false;limit=0;
    for(const waiter of waiting.values()){clearTimeout(waiter.timer);waiter.reject(new Error('连接已关闭'));}
    waiting.clear();jobs.length=0;
    byId('fileSource').value='';byId('fileHistory').replaceChildren();byId('fileOutbox').replaceChildren();
    byId('fileHome').hidden=true;filter.value='all';filter.disabled=true;renderFilter();
    byId('fileList').disabled=byId('fileUpload').disabled=byId('fileClear').disabled=true;
    hint('需宿主单独授权文件读取或发送，断开后未完成任务须重新选择');
  };
  const bind=message=>{
    reset();
    if(!Number.isSafeInteger(message.fileLimit)||message.fileLimit<=0)return;
    limit=Math.min(max,message.fileLimit);
    read=message.fileRead===true;write=message.fileWrite===true;
    byId('fileList').disabled=!read;byId('fileUpload').disabled=!write;
    byId('fileHome').hidden=filter.disabled=!(read||write);renderFilter();
    if(read||write)hint('已授权'+(read?'接收 ':'')+(write?'发送':'')+'，单项上限 '+Math.floor(limit/1048576)+' MiB，最多 8 个任务');
  };
  return {bind,reset,beforeVideo,busy,receive};
};
