// 应用路径、参数和网卡地址始终留在宿主，页面只持有权限范围内的标识与标题。
function setupShortcuts(){
  const reasons={access_denied:'没有该目标的权限',shortcut_stale:'宿主目录已更新，请放弃旧编辑并刷新',
    shortcut_busy:'其他控制者或本次视频占用，结束后刷新',shortcut_changed:'应用文件已变化，请宿主重新确认',
    shortcut_platform:'需要交互式的 Windows 普通用户会话',shortcut_frequent:'请至少间隔 10 秒再试',
    shortcut_invalid:'目录选择无效，请刷新',shortcut_config:'宿主配置无效',shortcut_path:'请宿主检查应用路径'};
  const results={'shortcut.launch':'宿主已接受启动，窗口显示请在画面中确认',
    'shortcut.wake':'辅助宿主已发出唤醒包，开机结果请另行核对','config.set':'已保存快捷顺序'};
  const selected=byId('quickSelected'),matches=byId('quickResults'),input=byId('quickSearch'),commands=byId('quickCommands');
  const note=text=>{byId('quickNote').textContent=text;};
  let enabled=false,state=null,draft=null,pending=null,seq=0,stale=false;
  const button=(label,action,disabled=false)=>{
    const el=document.createElement('button');el.textContent=label;el.onclick=action;el.disabled=disabled;return el;
  };
  const title=item=>item.title+(item.kind==='app'?' · 应用':' · 辅助唤醒')+(item.available?'':' · 当前不可用');
  const dirty=()=>!!draft&&JSON.stringify(draft)!==JSON.stringify(state.selected);
  const request=(type,target)=>{
    if(pending||!enabled||!ready)return;
    const id='quick-'+(++seq);
    const timer=setTimeout(()=>{
      if(pending?.id!==id)return;
      pending=null;note('未确认结果，请刷新后核实，不要重复操作');render();
    },15000);
    pending={id,type,timer};note('等待宿主确认…');render();
    send({type,id,scope:'access.shortcuts',target,revision:state?.revision,
      data:type==='config.set'?JSON.stringify(draft):undefined});
  };
  const discard=()=>{
    if(dirty()&&!confirm('放弃未保存的快捷列表更改？'))return;
    draft=null;stale=false;input.value='';request('shortcut.list');
  };
  const change=(id,position)=>{
    if(!draft||pending||stale)return;
    const edited=draft.filter(key=>key!==id);
    if(position>=0)edited.splice(position,0,id);
    if(edited.length>16){note('最多添加 16 个快捷目标');return;}
    draft=edited;render();
  };
  const search=()=>{
    matches.replaceChildren();
    if(!draft)return;
    const key=input.value.trim().toLowerCase();
    const items=state.items.filter(x=>!draft.includes(x.id)&&x.title.toLowerCase().includes(key));
    matches.replaceChildren(...items.map(item=>button('添加 '+title(item),()=>change(item.id,draft.length),!!pending||stale)));
    if(!items.length)matches.textContent='没有匹配的可添加目标';
  };
  const start=item=>{
    const question=item.kind==='app'?'在当前宿主启动「'+item.title+'」？':'由当前宿主发出唤醒包给「'+item.title+'」？';
    if(confirm(question))request(item.kind==='app'?'shortcut.launch':'shortcut.wake',item.id);
  };
  const render=()=>{
    selected.replaceChildren();commands.replaceChildren();byId('quickFind').hidden=!draft;
    byId('quickHome').hidden=!enabled;
    search();
    if(!enabled)return;
    if(draft){
      commands.append(button('保存顺序',()=>request('config.set'),!!pending||!dirty()||stale),
        button('放弃编辑',discard,!!pending));
    }else{
      commands.append(button('编辑快捷列表',()=>{
        draft=[...state.selected];input.value='';note('搜索并添加授权目标，保存后生效');render();
      },!state||state.busy||!!pending),button('刷新快捷目标',discard,!!pending));
    }
    if(!state)return;
    for(const [index,id] of (draft||state.selected).entries()){
      const item=state.items.find(x=>x.id===id),row=document.createElement('article');
      if(draft){
        const label=document.createElement('p');label.textContent=title(item);row.append(label);
        row.append(button('上移',()=>change(id,index-1),!index||!!pending||stale),
          button('下移',()=>change(id,index+1),index===draft.length-1||!!pending||stale),
          button('移除',()=>change(id,-1),!!pending||stale));
      }else row.append(button(title(item),()=>start(item),!item.available||!!pending));
      selected.append(row);
    }
    if(!draft&&!state.selected.length)selected.textContent='尚未添加快捷目标';
  };
  const reset=()=>{
    clearTimeout(pending?.timer);state=pending=draft=null;enabled=stale=false;input.value='';
    note('请连接支持快捷操作的插件并配置独立授权');render();
  };
  const receive=m=>{
    if(m.type==='session.ready'){
      enabled=m.shortcuts===true;
      if(enabled)note('正在读取宿主快捷目录');render();return false;
    }
    if(m.scope!=='access.shortcuts'&&!String(m.id||'').startsWith('quick-'))return false;
    if(!enabled||m.id&&m.id!==pending?.id)return true;
    const own=!!m.id,action=own?pending.type:'';
    if(own){clearTimeout(pending.timer);pending=null;}
    if(m.type==='operation.error'){
      if(m.error==='shortcut_stale')stale=true;
      note(reasons[m.error]||'未能完成操作，请检查辅助设备与目标');render();return true;
    }
    try{
      const next=JSON.parse(m.data);
      if(!Array.isArray(next.items)||!Array.isArray(next.selected)||next.items.length>64||next.selected.length>16||
        !/^[a-f0-9]{64}$/.test(next.revision)||new Set(next.selected).size!==next.selected.length||
        new Set(next.items.map(item=>item.id)).size!==next.items.length||
        next.items.some(item=>!['wake','app'].includes(item.kind)||!/^[\w-]{1,48}$/.test(item.id)||typeof item.title!=='string'||item.title.length>64)||
        next.selected.some(id=>!next.items.some(item=>item.id===id)))throw new Error();
      if(!own&&draft){
        if(state.revision!==next.revision){stale=true;note(reasons.shortcut_stale);}
        render();return true;
      }
      state=next;draft=null;stale=false;input.value='';
      note(results[action]||(state.busy?reasons.shortcut_busy:state.items.length?'选择已保存目标或编辑快捷列表':'宿主未为当前身份登记目标'));
    }catch{note('无效的宿主快捷目录，请刷新');}
    render();return true;
  };
  input.oninput=search;
  byId('quickHome').onclick=()=>{
    tools(true);selectTool('device');byId('quickPanel').open=true;byId('quickPanel').scrollIntoView({block:'center'});
  };
  return {reset,receive};
}
