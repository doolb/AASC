import {examples} from './examples-data.mjs';

// 示例浏览独立于工作台；只有用户明确打开副本时才交给现有存档入口。
export function initExamples({openCopy}){
  const $=id=>document.getElementById(id),dialog=$('examplesDialog');
  let example=null,index=0,request=0,loading=false;
  const button=(text,action)=>{const node=document.createElement('button');node.textContent=text;node.onclick=action;return node};
  function invalidate(){request++;loading=false;$('exampleOpen').disabled=false;$('exampleStatus').textContent=''}
  function close(){invalidate();dialog.close()}
  function image(node,url,description){
    const retry=node=== $('exampleImage')?$('exampleImageRetry'):$('exampleFullRetry');
    retry.hidden=true;node.alt=description;
    node.onload=()=>{retry.hidden=true};node.onerror=()=>{retry.hidden=false};
    retry.onclick=()=>{retry.hidden=true;node.src=url};node.src=url;
  }
  function list(){
    invalidate();example=null;dialog.classList.remove('showingSteps');
    $('exampleList').hidden=false;$('exampleDetail').hidden=true;$('examplesTitle').textContent='折纸示例';
    const fragment=document.createDocumentFragment();
    for(const item of examples){
      const card=document.createElement('article');card.className='exampleCard';
      const cover=document.createElement('img');cover.src=item.cover;cover.alt=item.name+'的实际成品';cover.loading='lazy';cover.width=1100;cover.height=820;
      const title=document.createElement('h3');title.textContent=item.name;
      const body=document.createElement('p');body.textContent=item.summary;
      const actions=document.createElement('div');actions.className='exampleActions';
      const view=button('查看步骤',()=>detail(item));view.className='primary';view.dataset.example=item.id;
      const open=button('打开成品副本',()=>{detail(item);loadCopy()});open.dataset.openExample=item.id;
      cover.onerror=()=>{cover.alt='封面暂未加载，可进入步骤页重试'};
      actions.append(view,open);card.append(cover,title,body,actions);fragment.append(card);
    }
    $('exampleList').replaceChildren(fragment);
  }
  function detail(item){
    invalidate();example=item;index=0;dialog.classList.add('showingSteps');
    $('exampleList').hidden=true;$('exampleDetail').hidden=false;$('examplesTitle').textContent=item.name;
    $('exampleJump').replaceChildren(...item.steps.map((step,i)=>{const option=document.createElement('option');option.value=i;option.textContent=(i+1)+' · '+step.title;return option}));
    step();$('exampleBack').focus();dialog.scrollTop=0;
  }
  function step(){
    const data=example.steps[index];$('exampleStepTitle').textContent=(index+1)+' / '+example.steps.length+' · '+data.title;
    $('exampleStepText').textContent=data.body;$('exampleJump').value=index;
    $('examplePrevious').disabled=index===0;$('exampleNext').disabled=index===example.steps.length-1;
    image($('exampleImage'),data.image,data.title+'：实际操作截图');
    $('exampleImageButton').setAttribute('aria-label','放大第'+(index+1)+'步原图');
  }
  async function loadCopy(){
    if(loading||!example)return;
    loading=true;const token=++request,item=example;$('exampleOpen').disabled=true;$('exampleStatus').textContent='正在打开成品…';
    try{
      const response=await fetch(item.desk,{signal:AbortSignal.timeout(30000)});
      if(!response.ok)throw Error('成品暂时加载失败，请重试');
      const text=await response.text();if(text.length>4e6)throw Error('成品数据过大');
      let data;try{data=JSON.parse(text)}catch{throw Error('成品文件损坏，请重试')}
      if(token!==request||!dialog.open)return;
      openCopy(data);close();$('homeBtn').focus();
    }catch(error){if(token===request&&dialog.open)$('exampleStatus').textContent=error.name==='TimeoutError'?'加载超时，请重试':error.message||'无法打开成品，请重试'}
    finally{if(token===request){loading=false;$('exampleOpen').disabled=false}}
  }
  $('examples').onclick=()=>{list();dialog.showModal()};
  $('examplesClose').onclick=close;dialog.addEventListener('close',()=>{invalidate();($('home').hidden?$('homeBtn'):$('examples')).focus()});
  dialog.addEventListener('cancel',invalidate);
  // 弹窗中键盘只用于浏览，不能落到背后的操纸快捷键。
  dialog.addEventListener('keydown',event=>{event.stopPropagation()});
  $('exampleBack').onclick=()=>{const id=example.id;list();dialog.querySelector('[data-example="'+id+'"]').focus()};
  $('examplePrevious').onclick=()=>{index=Math.max(0,index-1);step()};
  $('exampleNext').onclick=()=>{index=Math.min(example.steps.length-1,index+1);step()};
  $('exampleJump').onchange=()=>{index=Number($('exampleJump').value);step()};
  $('exampleOpen').onclick=loadCopy;
  $('exampleImageButton').onclick=()=>{const data=example.steps[index];image($('exampleFullImage'),data.image,data.title);$('exampleFullTitle').textContent=data.title;$('exampleImageDialog').showModal()};
  $('exampleFullClose').onclick=()=>$('exampleImageDialog').close();
  $('exampleImageDialog').addEventListener('keydown',event=>event.stopPropagation());
}
