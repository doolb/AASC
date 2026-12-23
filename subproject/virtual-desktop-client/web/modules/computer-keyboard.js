// 名称只作为显示文本，所有键码都来自与原生端相同的有限目录。
function setupComputerKeyboard(){
  const defaults='复制=CTRL+C;粘贴=CTRL+V;剪切=CTRL+X;全选=CTRL+A;撤销=CTRL+Z;重做=CTRL+Y;任务切换=ALT+TAB;显示桌面=WIN+D;任务视图=WIN+TAB';
  const rows=['ESC F1 F2 F3 F4 F5 F6 F7 F8 F9 F10 F11 F12','1 2 3 4 5 6 7 8 9 0 BACKSPACE',
    'TAB Q W E R T Y U I O P','A S D F G H J K L ENTER','SHIFT Z X C V B N M UP','CTRL WIN ALT SPACE LEFT DOWN RIGHT','INSERT DELETE HOME END PGUP PGDN'];
  const selected=new Set(),buttons=new Map(),held=new Map();
  const message=text=>byId('pcNotice').textContent=text;
  const combo=byId('pcCombo');
  const render=()=>{
    byId('pcActions').hidden=!combo.checked;
    byId('pcSend').disabled=selected.size===0;
    byId('pcSend').textContent='发送 '+Array.from(selected,k=>k.Label).join('+');
    for(const [key,button] of buttons)button.classList.toggle('pressed',selected.has(key)||held.has(key));
  };
  const reset=()=>{selected.clear();held.clear();render();};
  shortcutResets.add(reset);
  function pulse(keys){
    if(!ready||!canControl()||!keys.length)return;
    const source={};
    for(const key of keys)heldInput(source,'Key',key.VirtualKey,true);
    const timer=setTimeout(()=>{
      pulseTimers.delete(timer);
      for(const key of keys.slice().reverse())heldInput(source,'Key',key.VirtualKey,false);
    },65);
    pulseTimers.add(timer);
  }
  function shortcuts(text){
    const {name,check,parse}=mappingSchema,seen=new Set();
    check(text.length<=2048,'快捷键文本不能超过 2048 字符');
    const entries=text.split(';').map(s=>s.trim()).filter(Boolean);
    check(entries.length&&entries.length<=24,'请保留 1–24 个快捷键');
    const fragment=document.createDocumentFragment();
    for(const entry of entries){
      const parts=entry.split('=');
      check(parts.length===2,'格式示例 复制=CTRL+C;桌面=WIN+D');
      const label=name(parts[0],20),key=label.toUpperCase();
      check(!seen.has(key),'请使用不重复的名称');seen.add(key);
      const keys=parse(parts[1]);
      check(keys.every(k=>k.ScanCode),'此处仅支持键盘按键');
      const button=document.createElement('button');
      button.textContent=label;button.title=keys.map(k=>k.Label).join('+');
      button.addEventListener('click',()=>pulse(keys));fragment.append(button);
    }
    return fragment;
  }
  const editor=byId('pcEdit');
  try{
    editor.value=localStorage.getItem('vd.shortcuts')??defaults;
    byId('pcShortcuts').replaceChildren(shortcuts(editor.value));
  }catch{
    editor.value=defaults;byId('pcShortcuts').replaceChildren(shortcuts(defaults));
    message('暂用默认快捷键，原数据保留');
  }
  byId('pcSave').addEventListener('click',()=>{
    try{
      const next=shortcuts(editor.value);
      localStorage.setItem('vd.shortcuts',editor.value);
      release();byId('pcShortcuts').replaceChildren(next);message('已保存快捷键');
    }catch(error){message(error.message);}
  });
  combo.addEventListener('change',release);
  byId('pcReset').addEventListener('click',reset);
  byId('pcSend').addEventListener('click',()=>{pulse([...selected]);reset();});
  byId('pcKeyboard').addEventListener('toggle',e=>{if(!e.target.open)release();});
  const fragment=document.createDocumentFragment();
  for(const row of rows){
    const group=document.createElement('div');fragment.append(group);
    for(const label of row.split(' ')){
      const key=mappingSchema.catalog.get(label);
      const button=document.createElement('button');
      button.textContent=label;button.dataset.pc=label;group.append(button);buttons.set(key,button);
      button.addEventListener('pointerdown',event=>{
        event.preventDefault();
        if(!ready||!canControl()||held.has(key))return;
        if(combo.checked){
          if(!selected.delete(key)){
            if(selected.size>=4){message('最多 4 键，再点已选键可移除');return;}
            selected.add(key);
          }
        }else{
          button.setPointerCapture(event.pointerId);held.set(key,event.pointerId);
          heldInput(button,'Key',key.VirtualKey,true);
        }
        render();
      });
      for(const type of ['pointerup','pointercancel','lostpointercapture'])button.addEventListener(type,event=>{
        if(held.get(key)!==event.pointerId)return;
        held.delete(key);heldInput(button,'Key',key.VirtualKey,false);render();
      });
    }
  }
  byId('pcRows').append(fragment);render();
}
