// 管理入口仅在宿主确认回环管理身份后出现。申请阶段只回送本次 id，绝不使用尚未就绪的会话发送普通操作。
function setupAssistance(){
  const errors={assistance_changed:'控制者已变化，请重新核对连接再确认',assistance_release_failed:'旧连接未能释放操作，本次接管已拒绝',assistance_offline:'宿主未开启协助或接待页已离开前台',assistance_busy:'有其他控制者或接待页正在使用，请先检查连接',
    assistance_timeout:'宿主确认超时，请重新申请',assistance_cancelled:'申请已取消或过期',assistance_denied:'宿主拒绝了本次协助'};
  const labels={media:'画面和声音',input:'键鼠、文字和手柄',clipboard:'剪贴板',display:'显示器',power:'电源',
    'workstation.lock':'立即锁屏及断开锁屏（需在本机登录）','audio.mute':'临时静音宿主多媒体输出',
    'annotate':'临时批注','media.turn':'媒体中转',apps:'快捷应用',wake:'辅助唤醒',settings:'设置',telemetry:'性能信息','files.read':'接收文件','files.write':'发送文件'};
  let host=false,assisted=false,enabled=false,clock=null,pending='',times=0,seq=0,signature='';
  const note=text=>{byId('assistStatus').textContent=text;};
  const alert=document.createElement('aside');
  alert.id='assistAlert';alert.setAttribute('role','status');alert.hidden=true;
  const alertText=document.createElement('span'),stop=document.createElement('button');
  stop.textContent='结束共享';alert.append(alertText,stop);document.body.append(alert);
  const act=(type,target,revision)=>{
    if(!host||!ready||document.hidden&&type!=='assist.close')return;
    send({type,id:'assist-'+(++seq),target,revision});
  };
  const end=()=>act('assist.close');
  const showPanel=()=>{tools(true);selectTool('device');byId('assistHost').scrollIntoView({block:'center'});};
  stop.addEventListener('click',end);
  alertText.addEventListener('click',showPanel);
  byId('assistOpen').addEventListener('click',()=>{
    if(confirm('允许收到本机协助申请吗？每项请求仍要你确认。请保持此页面在前台。'))act('assist.open');
  });
  byId('assistStop').addEventListener('click',end);
  byId('assistAll').addEventListener('click',()=>{
    if(confirm('断开本插件的其他控制者和协助连接？这会停止他们的操作和未完成任务。'))act('assist.endAll');
  });
  document.addEventListener('visibilitychange',()=>{
    if(!host)return;
    if(document.hidden)end();else act('assist.poll');
  });
  const reset=()=>{
    clearInterval(clock);clock=null;host=assisted=enabled=false;signature=pending='';times=0;
    byId('assistHost').hidden=alert.hidden=true;
    byId('assistPeers').replaceChildren();byId('assistPending').replaceChildren();
    byId('controllerStatus').textContent='';note('当前未开启接待');
    byId('assistOpen').disabled=byId('assistStop').hidden=true;
    byId('assistOpen').hidden=false;byId('assistAll').disabled=true;
  };
  const approval=(current,message,fail)=>{
    const id=message.id;
    if(!/^[a-f0-9]{32}$/.test(id)||pending&&pending!==id||++times>80){void fail('协助申请无效');return;}
    if(!pending){
      pending=id;clearTimeout(connectTimer);
      connectTimer=setTimeout(()=>fail('协助确认超时，请重新申请'),35000);
      status('正在等待宿主同意，30 秒内可取消');
    }
    current.send(JSON.stringify({type:'assist.wait',id}));
  };
  const count=message=>{
    if(!Number.isSafeInteger(message.controllerCount))return;
    byId('controllerStatus').textContent=(assisted?'宿主已同意本次协助 · ':'')+'当前插件控制者 '+message.controllerCount+' 人';
  };
  const bind=message=>{
    host=message.assistanceHost===true;
    assisted=message.assisted===true;count(message);pending='';times=0;
    byId('assistHost').hidden=!host;
    if(host){
      act('assist.poll');
      clock=setInterval(()=>{if(!document.hidden)act('assist.poll');},1500);
    }
  };
  const card=(peer,request,state)=>{
    const row=document.createElement('article'),info=document.createElement('p');
    const title=peer.label+' · '+String(peer.id).slice(0,8);
    const scopes=peer.scopes.map(scope=>labels[scope]||scope).join('、');
    info.textContent=(request?'请求协助 · ':peer.assisted?'正在协助 · ':'已连接 · ')+title+(scopes?' · '+scopes:'');
    row.append(info);
    const add=(label,action)=>{
      const button=document.createElement('button');button.textContent=label;button.disabled=!!peer.closing;
      button.onclick=action;row.append(button);
    };
    if(request){
      add('拒绝',()=>act('assist.reject',peer.id));
      if(state.peers.length&&state.revision){
        const affected=state.peers.map(p=>p.label+' · '+p.id.slice(0,8)).join('、');
        add('确认接管',()=>{
          if(document.hidden||!enabled||state.peers.some(p=>p.closing))return;
          if(confirm('结束 '+affected+' 的连接和未完成任务，改由 '+title+' 协助？\\n本次权限包括'+scopes+'。释放完成后对方可能看到隐私或更改本机内容。'))
            act('assist.takeover',peer.id,state.revision);
        });
        row.lastElementChild.disabled=state.peers.some(p=>p.closing);
      }else add('同意本次',()=>{
        if(document.hidden||!enabled)return;
        if(confirm('确认向 '+title+' 授权本次协助？\n权限包括'+scopes+'。对方可能看到隐私或更改本机内容。'))act('assist.accept',peer.id);
      });
    }else add(peer.closing?'正在断开':'断开此连接',()=>{
      if(confirm('确认断开 '+title+'？'))act('assist.end',peer.id);
    });
    return row;
  };
  const receive=message=>{
    if(message.type==='session.pong')count(message);
    if(!host||!String(message.id||'').startsWith('assist-'))return false;
    if(message.type==='operation.error'){note(errors[message.error]||'本机管理请求未获准');return true;}
    if(message.type!=='assist.current')return false;
    count(message);
    if(signature===message.data)return true;
    const state=JSON.parse(message.data);signature=message.data;
    enabled=!!state.enabled;
    byId('assistOpen').hidden=enabled;byId('assistOpen').disabled=!!state.busy;
    byId('assistStop').hidden=!enabled;byId('assistAll').disabled=!state.peers.length||state.busy;
    const sharing=state.peers.filter(p=>p.assisted&&!p.closing);
    const text=state.busy?'另一接待页正在使用':!enabled?'协助未开启':
      sharing.length?'正在共享给 '+sharing.map(p=>p.label).join('、'):
      state.pending.length?'有 '+state.pending.length+' 项申请，请在设备页核对':'正在接待，等待申请';
    note(text);alert.hidden=!enabled;alertText.textContent=text;
    byId('assistPending').replaceChildren(...state.pending.map(p=>card(p,true,state)));
    byId('assistPeers').replaceChildren(...state.peers.map(p=>card(p,false)));
    return true;
  };
  return {bind,reset,receive,approval,errors};
}
