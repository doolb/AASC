// 本机地址和权限独立。设备库不接收令牌或账户，不从历史记录自动发起连接。
function setupDevices(){
  const storage='vd.devices',labels=['已连接','插件可达 · 待认证','尚未检查','离线或不可达'];
  const address=byId('address'),port=byId('port'),name=byId('deviceName'),partner=byId('devicePartner');
  const rows=byId('deviceRows'),search=byId('deviceSearch'),favorites=byId('deviceFavorites');
  const states=new Map();
  let devices=[],active='',writable=true,checking=null,expires=null;
  const notice=text=>byId('deviceNotice').textContent=text;
  function validate(ok,reason='设备库格式不正确'){if(!ok)throw new Error(reason);}
  function endpoint(raw,value,ipOnly=true){
    validate(typeof raw==='string'&&Number.isInteger(value)&&value>=1024&&value<=65535,'请填写有效的地址和插件端口');
    let host=raw.trim();
    if(host.includes(':')&&!host.startsWith('['))host='['+host+']';
    validate(/^[\da-z.-]{1,253}$/i.test(host)||/^\[[0-9a-f.:]+\]$/i.test(host),'地址含无效字符');
    let url;
    try{url=new URL('ws://'+host+':'+value+'/session');}catch{throw new Error('宿主地址格式错误');}
    const canonical=url.hostname.toLowerCase();
    const ipv4=/^\d+\.\d+\.\d+\.\d+$/.test(canonical);
    if(ipOnly)validate(ipv4||canonical.startsWith('['),'设备库只保留有效 IP 地址');
    if(ipv4)validate(canonical===host&&Number(canonical.split('.')[0])<224&&canonical!=='0.0.0.0','请使用完整的 IPv4 单播地址');
    validate(canonical!=='[::]'&&!canonical.startsWith('[ff'),'请使用有效单播地址');
    return {address:canonical,port:value};
  }
  function normalize(value){
    const place=endpoint(value.address,value.port);
    const title=String(value.name??'').trim()||place.address;
    validate(title.length<=64&&!/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/.test(title),'名称最多 64 个可见字符');
    const mac=String(value.mac??'').replace(/[:-]/g,'').toUpperCase();
    validate(!mac||/^[A-F0-9]{12}$/.test(mac),'MAC 应为 6 组十六进制数字');
    validate(value.last===undefined||Number.isSafeInteger(value.last)&&value.last>=0&&value.last<=253402300799999);
    return {...place,name:title,mac:mac?mac.match(/../g).join(':'):'',favorite:value.favorite===true,partner:value.partner===true,last:value.last||0};
  }
  const id=d=>d.address+':'+d.port;
  try{
    const raw=localStorage.getItem(storage);
    if(raw!==null){
      validate(raw.length<=131072);
      const library=JSON.parse(raw);validate(library.version===1&&Array.isArray(library.items)&&library.items.length<=32);
      const loaded=library.items.map(normalize);
      validate(new Set(loaded.map(id)).size===loaded.length);devices=loaded;
    }
  }catch{writable=false;notice('本地设备库读取失败，已保护原数据，可手工连接');}
  function save(items){
    validate(writable,'无法写入设备库，请检查原数据和存储权限');
    validate(items.length<=32,'最多保存 32 台设备，请先移除不需要的记录');
    const serialized=JSON.stringify({version:1,items});
    validate(serialized.length<=131072,'设备库过大');
    localStorage.setItem(storage,serialized);devices=items;render();
  }
  function store(remember){
    const place=endpoint(address.value,Number(port.value)),old=devices.find(d=>id(d)===id(place));
    if(remember)active=id(place);
    const value=remember&&old?old:normalize({...place,name:name.value,mac:byId('mac').value,partner:partner.checked,favorite:old?.favorite});
    save([...devices.filter(d=>id(d)!==id(place)),{...value,last:remember?Date.now():old?.last||0}]);
  }
  function clearTarget(){
    byId('token').value=byId('account').value=byId('mac').value=name.value='';
    partner.checked=false;
    byId('snapshotImage').removeAttribute('src');byId('snapshotImage').style.display='none';
  }
  function choose(device){
    if(active===id(device)){showScreen('workspace');return;}
    validate(!socket&&!byId('connect').disabled,'请先断开当前连接');
    clearTarget();address.value=device.address;port.value=device.port;byId('mac').value=device.mac;
    name.value=device.name;partner.checked=device.partner;byId('deviceAddress').textContent=id(device);
    notice('已选择 '+id(device)+'，请核实目标并输入凭证');byId('token').focus();
  }
  function state(device){
    if(active===id(device))return 0;
    const entry=states.get(id(device));
    return entry&&entry.until>performance.now()?entry.ok?1:3:2;
  }
  function stopCheck(){
    const old=checking;checking=null;
    if(old){clearTimeout(old.timer);old.ws.close();}
  }
  function check(device){
    stopCheck();
    if(active===id(device)){render();notice('当前会话已连接');return;}
    notice('正在检查 '+id(device));
    const ws=new WebSocket('ws://'+id(device)+'/session');
    const done=ok=>{
      if(checking?.ws!==ws)return;
      stopCheck();states.set(id(device),{ok,until:performance.now()+60000});
      notice(device.name+' · '+labels[state(device)]);render();
    };
    checking={ws,timer:setTimeout(()=>done(false),3000)};
    ws.addEventListener('open',()=>done(true));
    for(const event of ['error','close'])ws.addEventListener(event,()=>done(false));
  }
  function remove(device){
    validate(active!==id(device)&&(!socket||ready),'请先断开或取消该连接');
    if(!window.confirm('移除本机记录「'+device.name+'」？宿主授权保持不变。'))return;
    stopCheck();save(devices.filter(d=>d!==device));states.delete(id(device));
    if(address.value===device.address&&Number(port.value)===device.port)clearTarget();
    notice('已移除本机记录');
  }
  const guard=run=>()=>{try{run();}catch(error){notice(error.message);}};
  function render(){
    const fragment=document.createDocumentFragment();
    let group=-1;
    const filter=search.value.trim().toLowerCase();
    const items=devices.filter(d=>(!favorites.checked||d.favorite)&&(d.name+' '+id(d)).toLowerCase().includes(filter))
      .sort((a,b)=>state(a)-state(b)||Number(b.favorite)-Number(a.favorite)||b.last-a.last||a.name.localeCompare(b.name));
    function add(parent,tag,text){
      const element=document.createElement(tag);element.textContent=text;parent.append(element);return element;
    }
    for(const device of items){
      const current=state(device);
      if(group!==current){group=current;add(fragment,'h3',labels[group]);}
      const card=add(fragment,'article','');
      add(card,'strong',(device.favorite?'★ ':'')+device.name+(device.partner?' · 伙伴':''));
      add(card,'p',id(device)+(device.mac?' · '+device.mac:'')).className='small';
      add(card,'p',device.last?'最近连接 '+new Date(device.last).toLocaleString():'尚无成功连接').className='small muted';
      const action=(text,fn)=>add(card,'button',text).addEventListener('click',guard(fn));
      action(current===0?'进入工作台':'选择',()=>choose(device));
      action(device.favorite?'取消收藏':'收藏',()=>save(devices.map(d=>d===device?{...d,favorite:!d.favorite}:d)));
      action('刷新',()=>check(device));action('移除',()=>remove(device));
    }
    if(!items.length)add(fragment,'p','没有匹配的设备');
    rows.replaceChildren(fragment);
    clearTimeout(expires);
    const times=[...states.values()].map(entry=>entry.until-performance.now()).filter(v=>v>0);
    if(times.length)expires=setTimeout(render,Math.min(...times)+10);
  }
  function lock(value){
    stopCheck();
    for(const field of [address,port,name,partner,byId('token')])field.disabled=value;
    byId('cancelConnect').hidden=!value||ready;
  }
  function connected(){
    lock(true);
    try{store(true);}catch(error){notice(error.message);render();}
  }
  function reset(){lock(false);active='';render();}
  for(const input of [address,port])input.addEventListener('input',()=>{if(!socket)clearTarget();});
  byId('deviceSave').addEventListener('click',guard(()=>{store(false);notice('已保存，不含令牌和账号');}));
  search.addEventListener('input',render);favorites.addEventListener('change',render);
  window.addEventListener('pagehide',stopCheck);
  render();
  return {endpoint,lock,connected,reset};
}
