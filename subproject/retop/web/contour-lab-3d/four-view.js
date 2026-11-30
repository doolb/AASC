/* 四图顺序使用同一GPU缓冲；Worker结束后释放原高模解析对象。 */
(() => {
  'use strict';
  const E=createContour3D(),F=createContourFourView(E),$=id=>document.getElementById(id),urls=[];
  let worker=null,job=0;
  function clearOutputs(){for(const url of urls)URL.revokeObjectURL(url);urls.length=0;$('views').replaceChildren();$('gridPreview').removeAttribute('src');$('gridDownload').removeAttribute('href');$('gridDownload').hidden=true;$('summary').textContent='';}
  function busy(value){$('render').disabled=value;$('model').disabled=value;$('texture').disabled=value;$('cancel').hidden=!value;}
  function status(text){$('status').textContent=text;}
  function blob(canvas){return new Promise((resolve,reject)=>canvas.toBlob(value=>value?resolve(value):reject(Error('PNG导出失败。')),'image/png'));}
  function link(blob){const url=URL.createObjectURL(blob);urls.push(url);return url;}
  async function imageData(file){
    if(!file)return null;
    const bitmap=await createImageBitmap(file),canvas=document.createElement('canvas');canvas.width=bitmap.width;canvas.height=bitmap.height;
    const context=canvas.getContext('2d');context.drawImage(bitmap,0,0);bitmap.close();return {width:canvas.width,height:canvas.height,data:context.getImageData(0,0,canvas.width,canvas.height).data};
  }
  function parse(file,current){
    const script=`const createContour3D=(${createContour3D.toString()});const createContourFourView=(${createContourFourView.toString()});
      onmessage=async event=>{try{const E=createContour3D(),F=createContourFourView(E),file=event.data,kind=file.name.split('.').pop().toLowerCase();postMessage({progress:'读取原模型…'});
      const readers={obj:async()=>E.parseOBJ(await file.text()),stl:async()=>E.parseSTL(await file.arrayBuffer()),json:async()=>{const data=JSON.parse(await file.text());return E.validate(data.mesh||data.source||data);}};
      if(!readers[kind])throw Error('请选择OBJ、STL或网格JSON。');const mesh=await readers[kind]();
      const packed=F.pack(mesh,text=>postMessage({progress:text}));postMessage({packed},[packed.data.buffer]);}catch(error){postMessage({error:error.message});}};`;
    return new Promise((resolve,reject)=>{
      const url=URL.createObjectURL(new Blob([script],{type:'text/javascript'}));try{worker=new Worker(url);}finally{URL.revokeObjectURL(url);}
      worker.onerror=event=>reject(Error(event.message||'模型读取失败。'));
      worker.onmessage=event=>{if(current!==job)return;const message=event.data;if(message.progress){status(message.progress);return;}if(message.error){reject(Error(message.error));return;}resolve(message.packed);};
      worker.postMessage(file);
    });
  }
  $('render').addEventListener('click',async()=>{
    const current=++job;let renderer=null;
    try{
      worker?.terminate();clearOutputs();const model=$('model').files[0];if(!model)throw Error('请先选择原模型。');busy(true);status('读取文件…');
      const packed=await parse(model,current);worker?.terminate();worker=null;if(current!==job)return;
      const image=await imageData($('texture').files[0]);if(current!==job)return;
      const canvas=$('renderCanvas');canvas.width=canvas.height=1024;renderer=F.renderer(canvas,packed,image);packed.data=null;
      const grid=document.createElement('canvas');grid.width=2048;grid.height=2144;const context=grid.getContext('2d');context.fillStyle='#ecf0e7';context.fillRect(0,0,grid.width,grid.height);
      const base=model.name.replace(/\.[^.]+$/,'').replace(/[<>:"/\\|?*]/g,'_');
      for(let i=0;i<F.views.length;i++){
        if(current!==job)return;const view=F.views[i];status(`渲染${view.label}（${i+1}/4）…`);renderer.draw(view);
        const png=await blob(canvas);if(current!==job)return;
        const url=link(png),card=document.createElement('article'),heading=document.createElement('h2'),preview=document.createElement('img'),download=document.createElement('a');
        heading.textContent=view.label;preview.src=url;preview.alt=view.label;download.href=url;download.download=`${base}-${view.id}.png`;download.textContent='下载 PNG';download.dataset.view=view.id;card.append(heading,preview,download);$('views').append(card);
        const x=(i%2)*1024,y=Math.floor(i/2)*1072;context.fillStyle='#264b3a';context.font='26px system-ui';context.fillText(view.label,x+24,y+33);context.drawImage(canvas,x,y+48);
        // 让浏览器更新进度，并允许用户取消下一张。
        await new Promise(resolve=>setTimeout(resolve,0));
      }
      const gridBlob=await blob(grid);if(current!==job)return;const gridURL=link(gridBlob);$('gridPreview').src=gridURL;$('gridDownload').href=gridURL;$('gridDownload').download=`${base}-four-views.png`;$('gridDownload').hidden=false;
      $('summary').textContent=`原模型：${packed.vertices.toLocaleString()} 顶点 · 实际渲染 ${packed.triangles.toLocaleString()} 三角面 · ${image?'原UV贴图':'灰模'}。单图1024×1024，拼图2048×2144。`;
      status('四视图已完成。正面、右侧和背面采用同一正交比例；斜视方位角、俯视角均为45°。');
    }catch(error){if(current===job){clearOutputs();status('导出失败：'+error.message);}}
    finally{renderer?.destroy();if(current===job){worker?.terminate();worker=null;busy(false);}}
  });
  $('cancel').onclick=()=>{job++;worker?.terminate();worker=null;clearOutputs();busy(false);status('已取消，可重新选择模型。');};
  window.addEventListener('beforeunload',()=>{worker?.terminate();for(const url of urls)URL.revokeObjectURL(url);});
})();
