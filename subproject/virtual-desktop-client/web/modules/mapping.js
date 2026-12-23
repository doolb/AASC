// 界面只编辑本地草稿。合法的新库持久化成功后再切换，导入的外部方案需要显式应用。
function setupMapping() {
  const schema=mappingSchema,storage='vd.mapping.library',get=name=>byId('mapping'+name);
  const notice=(text,error=false)=>{
    get('Notice').dataset.error=String(error);
    get('Notice').textContent=text;
  };
  const protect=fn=>async event=>{try{await fn(event);}catch(error){notice(error.message||'操作失败',true);}};
  const on=(name,fn,type='click')=>get(name).addEventListener(type,protect(fn));
  const options=(name,values,value)=>{
    const element=get(name);
    element.replaceChildren(...values.map(([key,label])=>new Option(label,key)));
    if(value!=null&&values.some(([key])=>key===value))element.value=value;
  };
  let lib={Version:1,Selected:'local',Entries:[{Name:'默认方案',Id:'local',Imported:false,Scheme:schema.empty()}]};
  let draft=null,selected='',enabledBefore=false,writable=true,dirty=false;
  try {
    const serialized=localStorage.getItem(storage);
    if(serialized!==null)lib=schema.library(JSON.parse(serialized));
  }catch{
    writable=false;get('Manager').disabled=true;get('Enabled').disabled=true;
    notice('本地方案库无法读取，原数据已保留。请检查浏览器存储权限和方案格式。',true);
  }
  function current() {return lib.Entries.find(e=>e.Id===lib.Selected);}
  function preview() {
    const entry=lib.Entries.find(e=>e.Id===get('Entries').value);
    schema.check(entry,'请先选择方案');return entry;
  }
  function showPreview() {
    const empty=!get('Entries').value;
    for(const name of ['Copy','Delete','Rename','Apply','Export'])get(name).disabled=empty;
    if(empty){get('Preview').textContent='没有匹配的方案';return;}
    const {Name,Imported,Scheme:{Controls}}=preview();
    function describe(c) {
      const label=schema.describe(c);
      const binding=c.Steps.length?c.Steps.map(s=>s.Keys.map(k=>k.Label).join('+')+'@'+s.HoldMs+'/'+s.PauseMs).join(';'):c.Keys.map(k=>k.Label).join('+');
      return label+' · '+schema.kinds.get(c.Kind)+(binding?' · '+binding:'');
    }
    get('Preview').textContent=[Name+' · '+(Imported?'外部':'本地')+' · '+Controls.length+' 个控件',...Controls.map(describe)].join('\n');
  }
  function list(id=lib.Selected) {
    const query=get('Query').value.trim().toLowerCase(),filter=get('Filter').value;
    const values=lib.Entries.filter(e=>(!filter||e.Imported===(filter==='imported'))&&e.Name.toLowerCase().includes(query));
    options('Entries',values.map(e=>[e.Id,(e.Id===lib.Selected?'✓ ':'')+e.Name]),id);
    get('Current').textContent=current().Name;
    showPreview();
  }
  function commit(next,id=next.Selected,{disable=false}={}) {
    schema.check(writable,'请先恢复方案库');
    const saved=schema.library(next);
    try {localStorage.setItem(storage,JSON.stringify(saved));}
    catch {throw new Error('本地存储不足或不可用，已保留原方案');}
    // 写入失败时保留原开关和当前方案，避免状态栏和映射层不同步。
    release();lib=saved;
    if(disable)get('Enabled').checked=false;
    get('Filter').value='';get('Query').value='';get('Name').value='';
    list(id);runtime.restore();
  }
  function add(Scheme,Imported=false,fallback='') {
    const Name=schema.name(get('Name').value.trim()||fallback);
    const Id=schema.id();
    commit({...lib,Selected:Imported?lib.Selected:Id,Entries:[...lib.Entries,{Id,Name,Scheme,Imported}]},Id);
    notice(Imported?'导入成功，请核对全部按键和宏后手动应用':'已创建并选中 '+Name);
  }
  function bindEditor() {
    options('Kind',[...schema.kinds]);
    const mouse=['左键','右键','中键','侧键 1','侧键 2','上滚','下滚'];
    options('Key',[...schema.catalog].map(([label,key])=>[label,key.VirtualKey>=257?mouse[key.VirtualKey-257]+' · '+label:label]));
    on('Entries',showPreview,'change');on('Query',()=>list(),'input');on('Filter',()=>list(),'change');
    on('New',()=>add(schema.empty()));
    on('Copy',()=>add(preview().Scheme,false,preview().Name+' 副本'));
    on('Apply',()=>{commit({...lib,Selected:preview().Id});get('Enabled').checked=true;runtime.restore();notice('已应用 '+current().Name);});
    on('Rename',()=>{
      const entry=preview(),Name=schema.name(get('Name').value);
      commit({...lib,Entries:lib.Entries.map(e=>e===entry?{...e,Name}:e)},entry.Id);
      notice('方案已改名');
    });
    on('Delete',()=>{
      const entry=preview();
      schema.check(lib.Entries.length>1,'请至少保留一个方案');
      if(!confirm('删除本地保存的“'+entry.Name+'”？'))return;
      const Entries=lib.Entries.filter(e=>e!==entry);
      const removingCurrent=entry===current();
      const Selected=removingCurrent?Entries[0].Id:lib.Selected;
      commit({...lib,Entries,Selected},Selected,{disable:removingCurrent});
      notice('已删除该方案');
    });
    on('Export',()=>{
      const {Scheme}=preview();
      const url=URL.createObjectURL(new Blob([JSON.stringify(Scheme)],{type:'application/json'}));
      const a=document.createElement('a');a.href=url;a.download='vd-mapping.json';a.click();
      setTimeout(()=>URL.revokeObjectURL(url),1000);notice('已请求浏览器导出单份方案');
    });
    on('Import',()=>{get('File').value='';get('File').click();});
    on('File',async()=>{
      const file=get('File').files?.[0];
      if(!file)return;
      schema.check(file.size>0&&file.size<=262144,'只接受 1 字节至 256 KiB 的 JSON');
      const raw=await file.text();
      let data;
      try{data=JSON.parse(raw);}catch{throw new Error('方案不是有效的 JSON');}
      schema.check(!draft,'编辑期间不能导入');
      add(schema.scheme(data),true,file.name.replace(/\.json$/i,'').slice(0,32));
    },'change');
    on('Enabled',()=>{release();runtime.restore();notice(get('Enabled').checked?'开始视频后显示当前方案':'已关闭并释放控件');},'change');
    on('Kind',()=>{showKind();dirty=true;},'change');
    on('Controls',()=>pick(get('Controls').value),'change');
    on('Append',()=>{
      const el=get('Keys');
      const value=(el.value.trim()?el.value.trim()+'+':'')+get('Key').value;
      schema.parse(value);el.value=value;dirty=true;
    });
    for(const [id,binding] of [['Wasd','W+A+S+D'],['Arrows','UP+LEFT+DOWN+RIGHT'],['ClearKeys','']])
      on(id,()=>{get('Keys').value=binding;dirty=true;});
    on('Add',()=>{pick('');dirty=true;get('Kind').focus();});
    on('Remove',()=>{
      schema.check(selected,'请先选中控件');
      draft.Controls=draft.Controls.filter(c=>c.Id!==selected).map(c=>c.Group===selected?{...c,Group:''}:c);
      pick(draft.Controls[0]?.Id||'');
    });
    on('Clear',()=>{if(confirm('清空当前草稿的全部控件？')){draft.Controls=[];pick('');}});
    on('Edit',()=>begin());
    on('Update',()=>update());
    on('Cancel',()=>finish(false));
    on('Save',()=>save());
    get('Editor').addEventListener('input',event=>{
      if(!event.target.id.startsWith('mappingGlobal')&&!['mappingControls','mappingKey'].includes(event.target.id))dirty=true;
    });
  }
  function showKind() {
    const kind=get('Kind').value;
    get('ModeGroup').hidden=kind!=='button';
    get('KeyGroup').hidden=!['button','stick','freeStick'].includes(kind);
    get('StepsGroup').hidden=kind!=='macro';
    get('Group').disabled=['list','radial','freeStick','show'].includes(kind);
    if(get('Group').disabled)get('Group').value='';
  }
  const props=['Radius','Opacity','SensitivityX','SensitivityY'];
  const globals=['Opacity','Scale','ViewX','ViewY'];
  const switches=['Haptic','BlockOutside','PinchZoom'];
  function pick(id) {
    selected=id;dirty=false;
    options('Controls',[['','新控件'],...draft.Controls.map((c,i)=>[c.Id,(i+1)+' · '+schema.describe(c)])],id);
    const c=draft.Controls.find(item=>item.Id===id);
    const roots=draft.Controls.filter(item=>schema.folder(item)&&item!==c);
    options('Group',[['','独立控件'],...roots.map(item=>[item.Id,schema.describe(item)])],c?.Group||'');
    get('Kind').value=c?.Kind||'button';get('Title').value=c?.Title||'';get('Mode').value=c?.Mode||'hold';
    get('Keys').value=c?.Keys.map(k=>k.Label).join('+')||'';
    get('Steps').value=c?.Steps.map(s=>s.Keys.map(k=>k.Label).join('+')+'@'+s.HoldMs+'/'+s.PauseMs).join(';')||'CTRL+A@60/100;B@80/0';
    for(const prop of props)get(prop).value=c?.[prop]??(prop==='Radius'?.095:1);
    get('Remove').disabled=!id;get('Update').textContent=id?'更新控件':'放到画面';
    showKind();runtime.redraw();
  }
  function begin() {
    release();enabledBefore=get('Enabled').checked;
    get('Enabled').disabled=true;get('Manager').hidden=true;get('Editor').hidden=false;
    draft=schema.scheme(current().Scheme);
    for(const prop of globals)get('Global'+prop).value=draft[prop];
    for(const prop of switches)get('Global'+prop).checked=draft[prop];
    pick(draft.Controls[0]?.Id||'');
    notice('正在编辑 '+current().Name+'，画面触摸只调整布局');
  }
  function update() {
    const old=draft.Controls.find(c=>c.Id===selected);
    const Id=selected||schema.id(),Kind=get('Kind').value;
    const control={Id,Kind,Title:get('Title').value,Group:get('Group').value,Mode:Kind==='button'?get('Mode').value:'hold',
      X:old?.X??.5,Y:old?.Y??.5,Steps:Kind==='macro'?schema.parseSteps(get('Steps').value):[],
      Keys:!get('KeyGroup').hidden?schema.parse(get('Keys').value):[]};
    for(const prop of props)control[prop]=get(prop).valueAsNumber;
    const Controls=old?draft.Controls.map(c=>c===old?control:c):[...draft.Controls,control];
    draft=schema.scheme({...draft,Controls});
    pick(Id);notice('已更新草稿，可在画面中拖动控件');
  }
  function save() {
    if(dirty)update();
    const data={...draft};
    for(const prop of globals)data[prop]=get('Global'+prop).valueAsNumber;
    for(const prop of switches)data[prop]=get('Global'+prop).checked;
    commit({...lib,Entries:lib.Entries.map(e=>e===current()?{...e,Scheme:schema.scheme(data)}:e)});
    finish(true);
  }
  function finish(saved) {
    draft=null;selected='';dirty=false;
    get('Enabled').checked=saved||enabledBefore;get('Enabled').disabled=false;
    get('Editor').hidden=true;get('Manager').hidden=false;
    runtime.restore();notice(saved?'已保存并启用':'已取消编辑');
  }
  const runtime=createMappingRuntime({
    enabled:()=>get('Enabled').checked,editing:()=>!!draft,read:()=>draft||current().Scheme,selected:()=>selected,
    pick:id=>{if(selected!==id)pick(id);},
    drag:(id,X,Y)=>{const c=draft?.Controls.find(v=>v.Id===id);if(c){c.X=X;c.Y=Y;}},
    keyboard:()=>{tools(true);selectTool('input');textInputEl.focus();}
  });
  bindEditor();list();
  return {...runtime,editing:()=>!!draft};
}
