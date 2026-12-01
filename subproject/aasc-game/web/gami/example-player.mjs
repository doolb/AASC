import {createReplay} from './example-replay.mjs';
import {createExampleView} from './example-view.mjs';

export function createExamplePlayer(recipe,openCopy){
  const $=id=>document.getElementById(id),engine=createReplay(recipe),view=createExampleView($('exampleCanvas')),actions=recipe.actions;
  let position=0,playing=false,last=0,raf=0,disposed=false,pending=null,labelIndex=-1;
  $('exampleJump').replaceChildren(...actions.map((a,i)=>{const option=document.createElement('option');option.value=i;option.textContent=(i+1)+' · '+a.title;return option}));
  $('exampleTimeline').max=actions.length;$('exampleSpeed').value='1';
  function split(){const index=Math.min(actions.length-1,Math.floor(position));return {index,progress:position-index}}
  function pause(){playing=false;$('examplePlay').textContent=position>=actions.length?'重新播放':'播放';$('examplePlay').setAttribute('aria-pressed','false')}
  function draw(){
    const {index,progress}=split(),a=actions[index],start=performance.now();view.show(engine.sample(index,progress));
    $('exampleCanvas').dataset.solveMs=String(performance.now()-start);
    $('exampleJump').value=index;$('exampleTimeline').value=position;
    if(labelIndex!==index){$('exampleStepTitle').textContent=(index+1)+' / '+actions.length+' · '+a.title;$('exampleStepText').textContent=a.body;labelIndex=index}
    $('exampleProgress').textContent='本步 '+Math.round(progress*100)+'%';
    $('examplePrevious').disabled=position===0;$('exampleNext').disabled=position>=actions.length;
  }
  function fail(error){pause();$('exampleStatus').textContent='演算停止：'+error.message}
  function seek(value){pause();pending=Math.max(0,Math.min(actions.length,value));schedule()}
  function schedule(){if(!raf&&!disposed)raf=requestAnimationFrame(tick)}
  function tick(now){
    raf=0;if(disposed)return;
    try{
      if(pending!==null){position=pending;pending=null;draw()}
      else if(playing){const delta=last?Math.min(.12,(now-last)/1000):0;position=Math.min(actions.length,position+delta*Number($('exampleSpeed').value)/actions[split().index].duration);draw();if(position===actions.length)pause()}
    }catch(error){fail(error)}
    last=now;if(playing||pending!==null)schedule();
  }
  $('examplePlay').onclick=()=>{if(playing){pause();return}if(position>=actions.length)position=0;playing=true;last=0;$('examplePlay').textContent='暂停';$('examplePlay').setAttribute('aria-pressed','true');schedule()};
  $('examplePrevious').onclick=()=>seek(Math.max(0,Math.ceil(position)-1));
  $('exampleNext').onclick=()=>seek(Math.min(actions.length,Math.floor(position)+1));
  $('exampleJump').onchange=()=>seek(Number($('exampleJump').value));
  $('exampleTimeline').oninput=()=>seek(Number($('exampleTimeline').value));
  $('exampleResetView').onclick=()=>view.reset();
  $('exampleOpen').onclick=()=>{
    pause();if(pending!==null){position=pending;pending=null}try{const item=engine.copyEndpoint(Math.min(actions.length,Math.floor(position)+1));openCopy({version:1,name:recipe.name,items:[item]},item.standing?'place':'fold')}catch(error){$('exampleStatus').textContent=error.message}
  };
  function visibility(){if(document.hidden)pause()}
  document.addEventListener('visibilitychange',visibility);
  pause();try{draw()}catch(error){fail(error)}
  return {dispose(){disposed=true;cancelAnimationFrame(raf);document.removeEventListener('visibilitychange',visibility);view.dispose();for(const id of ['examplePlay','examplePrevious','exampleNext','exampleJump','exampleTimeline','exampleResetView','exampleOpen']){$(id).onclick=null;$(id).oninput=null;$(id).onchange=null}},seek};
}
