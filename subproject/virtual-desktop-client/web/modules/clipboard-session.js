// 每次异步操作都持有原始连接及当前订阅版本。浏览器权限框返回时可能已经切到另一台电脑。
function setupSessionClipboard(){
  const max=8*1024*1024,sync=byId('clipboardSync'),preview=byId('clipboardPreview');
  const image=byId('clipboardImagePreview'),copyImage=byId('clipboardImageCopyLocal'),copyText=byId('clipboardCopyLocal');
  const note=value=>byId('clipboardStatus').textContent=value;
  let epoch=0,serial=0,pendingText=null,pendingImage=null,meta=null,lastText='',blob=null,uri=null,lastSequence=null;
  const stamp=()=>{
    const version=epoch,current=socket;
    return ()=>!sessionWindow.active()&&version===epoch&&ready&&socket===current&&current?.readyState===1;
  };
  const request=()=>({id:'clip-'+(++serial),until:performance.now()+30000});
  const matches=(item,message)=>item&&message.id===item.id&&performance.now()<item.until;
  function clearImage(){
    if(uri)URL.revokeObjectURL(uri);
    uri=blob=null;image.removeAttribute('src');image.style.display='none';copyImage.disabled=true;
  }
  function invalidate(){
    epoch++;pendingText=pendingImage=meta=lastSequence=null;
  }
  function reset(){
    invalidate();clearImage();lastText=preview.value='';copyText.disabled=true;
  }
  const visible=()=>!sessionWindow.active()&&!document.hidden&&document.hasFocus()&&!byId('workspacePanel').hidden;
  function valid(buffer){
    if(buffer.byteLength<33||buffer.byteLength>max)return false;
    const view=new DataView(buffer);
    const width=view.getUint32(16),height=view.getUint32(20);
    return view.getUint32(0)===0x89504e47&&view.getUint32(4)===0x0d0a1a0a&&
      view.getUint32(8)===13&&view.getUint32(12)===0x49484452&&width>0&&height>0&&width<=8192&&height<=8192;
  }
  function showText(value){
    lastText=preview.value=value;copyText.disabled=!value;
  }
  async function copyLocalText(manual){
    const current=stamp(),text=preview.value;
    if(!current()||!clipboardSupported||!text)return;
    let copied=false;
    try{
      if(navigator.clipboard?.writeText){await navigator.clipboard.writeText(text);copied=true;}
    }catch{}
    if(!current()||text!==preview.value)return;
    if(!copied&&manual){
      try{preview.focus();preview.select();copied=document.execCommand('copy');}catch{}
    }
    note(copied?'已复制宿主文本（'+text.length+' 字）':'未取得写入权限，请手动复制预览文本');
  }
  async function copyLocalImage(){
    const current=stamp(),item=blob;
    if(!current()||!clipboardImageSupported||!item)return;
    let copied=false;
    try{
      if(navigator.clipboard?.write&&typeof ClipboardItem!=='undefined'){
        await navigator.clipboard.write([new ClipboardItem({'image/png':item})]);copied=true;
      }
    }catch{}
    if(current()&&item===blob)note(copied?'图片已复制到本机剪贴板':'未取得图片写入权限，可右键复制预览图');
  }
  function message(m){
    if(!ready||sessionWindow.active())return;
    switch(m.type){
      case 'clipboard.accepted':if(clipboardSupported)note('已写入宿主剪贴板');break;
      case 'clipboard.image.accepted':if(clipboardImageSupported)note('图片已同步到宿主剪贴板');break;
      case 'clipboard.text':{
        if(!clipboardSupported)return;
        const manual=matches(pendingText,m);
        if(!manual&&(m.id||!sync.checked))return;
        if(manual)pendingText=null;
        const value=m.data??'';
        if(typeof value!=='string'||value.length>262144){note('拒绝过长的剪贴板文本');return;}
        if(!manual&&value===lastText)return;
        showText(value);
        if(!value){note('宿主剪贴板为空');return;}
        if(manual||visible())void copyLocalText(manual);
        else note('已收到宿主文本，请在前台主动复制');
        break;
      }
      case 'clipboard.image':{
        meta=null;if(!clipboardImageSupported)return;
        const manual=!!matches(pendingImage,m);
        if(!manual&&(m.id||!sync.checked))return;
        if(manual)pendingImage=null;
        if(!m.size){if(manual)clearImage();note('宿主剪贴板暂无图片');return;}
        if(!Number.isInteger(m.size)||m.size<33||m.size>max){note('图片声明无效或超过 8 MiB 上限');return;}
        meta={size:m.size,sequence:m.sequence,manual,until:performance.now()+15000};
        break;
      }
    }
  }
  function frame(data){
    const header=meta;meta=null;
    if(sessionWindow.active()||!ready||!clipboardImageSupported||!header||(!header.manual&&!sync.checked))return;
    if(header.until<performance.now()||data.byteLength!==header.size||!valid(data)){note('剪贴板图片与声明不符');return;}
    if(!header.manual&&header.sequence>0&&header.sequence===lastSequence)return;
    lastSequence=header.sequence;clearImage();
    const current=stamp();
    const item=blob=new Blob([data],{type:'image/png'});
    const decoder=new Image();
    decoder.onload=()=>{
      if(!current()||item!==blob)return;
      image.src=uri;image.style.display='block';copyImage.disabled=false;
      if(header.manual||visible())void copyLocalImage();else note('图片可在前台预览和复制');
    };
    decoder.onerror=()=>{if(current()&&blob===item){clearImage();lastSequence=null;note('无法解码宿主图片');}};
    decoder.src=uri=URL.createObjectURL(item);
  }
  function pushText(value,manual=false){
    if(sessionWindow.active()||!ready||!clipboardSupported||!value)return;
    if(value.length>262144){note('文本超过 262144 字上限');return;}
    // 当前应用的一次性邀请只能由用户自行交给预期接收者，不能由自动同步转交任何插件。
    if(!manual&&(!sync.checked||value===lastText||/^vdm1\.[A-Za-z0-9_-]{43}$/.test(value.trim())))return;
    showText(value);
    send({type:'clipboard.set',id:request().id,data:value});
  }
  async function autoText(){
    if(!ready||!visible()||!clipboardSupported||!sync.checked||!navigator.clipboard?.readText)return;
    const current=stamp(),last=lastText;
    try{
      const text=await navigator.clipboard.readText();
      if(current()&&visible()&&last===lastText)pushText(text);
    }catch{if(current())note('无剪贴板读取权限，请使用输入框或主动粘贴');}
  }
  async function toPng(source,current){
    if(source.type==='image/png')return source.arrayBuffer();
    const bitmap=await createImageBitmap(source);
    try{
      if(!current()||bitmap.width>8192||bitmap.height>8192)throw new Error();
      const canvas=document.createElement('canvas');canvas.width=bitmap.width;canvas.height=bitmap.height;
      canvas.getContext('2d').drawImage(bitmap,0,0);
      const encoded=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
      if(!current()||!encoded||encoded.size>max)throw new Error();
      return encoded.arrayBuffer();
    }finally{bitmap.close?.();}
  }
  async function pushImage(source,current){
    if(!current()||!source||!clipboardImageSupported)return;
    if(source.size>max){note('图片超过 8 MiB 上限');return;}
    try{
      const png=await toPng(source,current);
      if(!current())return;
      if(!valid(png)){note('图片头、边长或大小无效');return;}
      const framed=new Uint8Array(1+png.byteLength);
      framed[0]=4;framed.set(new Uint8Array(png),1);
      socket.send(framed);note('正在发送图片到宿主');
    }catch{if(current())note('图片转换或发送失败');}
  }
  window.addEventListener('focus',autoText);
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)void autoText();});
  document.addEventListener('paste',event=>{
    if(!ready||!visible()||event.target?.closest?.('input,textarea,[contenteditable]'))return;
    const item=Array.from(event.clipboardData?.items||[]).find(i=>i.kind==='file'&&i.type.startsWith('image/'));
    if(item&&clipboardImageSupported){event.preventDefault();void pushImage(item.getAsFile(),stamp());return;}
    const text=event.clipboardData?.getData('text');
    if(clipboardSupported&&text){event.preventDefault();pushText(text,true);}
  });
  byId('clipboardPush').onclick=()=>{
    const value=textInputEl.value||preview.value;
    if(!value){note('请在上方输入框填写要发送的文本');return;}
    pushText(value,true);
  };
  byId('clipboardPull').onclick=()=>{
    if(sessionWindow.active()||!ready||!clipboardSupported)return;
    pendingText=request();send({type:'clipboard.get',id:pendingText.id});
  };
  sync.onchange=()=>{
    if(sessionWindow.active()){sync.checked=!sync.checked;return;}
    invalidate();
    if(ready&&clipboardSupported)send({type:'clipboard.subscribe',enabled:sync.checked});
  };
  copyText.onclick=()=>copyLocalText(true);
  byId('clipboardImagePull').onclick=()=>{
    if(sessionWindow.active()||!ready||!clipboardImageSupported)return;
    pendingImage=request();send({type:'clipboard.image.get',id:pendingImage.id});
  };
  byId('clipboardImagePush').onclick=async()=>{
    if(sessionWindow.active()||!ready||!clipboardImageSupported)return;
    const current=stamp();
    if(!navigator.clipboard?.read){note('浏览器不支持读取，切换到画面后按 Ctrl+V');return;}
    try{
      const entries=await navigator.clipboard.read();
      if(!current())return;
      for(const entry of entries){
        const type=entry.types.find(t=>t.startsWith('image/'));
        if(type){const source=await entry.getType(type);await pushImage(source,current);return;}
      }
      note('本机剪贴板暂无图片');
    }catch{if(current())note('无法读取剪贴板图片，切换到画面后按 Ctrl+V');}
  };
  copyImage.onclick=copyLocalImage;
  return {reset,message,frame,invalidate};
}
