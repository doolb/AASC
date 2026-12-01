import {examples} from './examples-data.mjs';

export function initExamples({openCopy}){
  const $=id=>document.getElementById(id),dialog=$('examplesDialog');let player=null,request=0;
  function stop(){request++;player?.dispose();player=null;$('exampleStatus').textContent=''}
  function list(){
    stop();$('exampleList').hidden=false;$('exampleDetail').hidden=true;$('examplesTitle').textContent='折纸示例';
    const cards=examples.map(item=>{
      const card=document.createElement('article');card.className='exampleCard';
      const symbol=document.createElement('div');symbol.className='exampleSymbol';symbol.textContent='折 → 鹤';symbol.setAttribute('aria-hidden','true');
      const title=document.createElement('h3');title.textContent=item.name;
      const description=document.createElement('p');description.textContent=item.summary;
      const button=document.createElement('button');button.className='primary';button.dataset.example=item.id;button.textContent='打开实时演示';button.onclick=()=>detail(item);
      card.append(symbol,title,description,button);return card;
    });$('exampleList').replaceChildren(...cards);
  }
  async function detail(item){
    stop();const token=request;$('exampleList').hidden=true;$('exampleDetail').hidden=false;$('examplesTitle').textContent=item.name+' · 实时折叠';$('exampleStatus').textContent='正在准备折纸…';$('exampleOpen').disabled=true;
    try{
      const [{craneRecipe},{createExamplePlayer}]=await Promise.all([import('./example-crane-recipe.mjs'),import('./example-player.mjs')]);
      if(token!==request||!dialog.open)return;
      // 每次进入建立新画布，释放过的 WebGL 上下文不会被再次复用。
      const canvas=$('exampleCanvas'),fresh=canvas.cloneNode(false);canvas.replaceWith(fresh);
      player=createExamplePlayer(craneRecipe,(data,tool)=>{openCopy(data,tool);dialog.close()});$('exampleStatus').textContent='';$('exampleOpen').disabled=false;
    }catch(error){if(token===request)$('exampleStatus').textContent='无法打开演示：'+error.message+'，请返回列表重试'}
  }
  $('examples').onclick=()=>{list();dialog.showModal()};$('examplesClose').onclick=()=>dialog.close();
  $('exampleBack').onclick=()=>{list();dialog.querySelector('[data-example]').focus()};
  dialog.addEventListener('close',()=>{stop();($('home').hidden?$('homeBtn'):$('examples')).focus()});
  dialog.addEventListener('cancel',stop);dialog.addEventListener('keydown',e=>e.stopPropagation());
}
