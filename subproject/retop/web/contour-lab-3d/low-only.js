/* 单档网页：生成只有面数一个参数，查看和导出不改变生成配置。 */
(() => {
  'use strict';
  const E=createContour3D(),T=createContourTextureTransfer(E),$=id=>document.getElementById(id);
  let result=null,worker=null,image=null,viewer=null;
  const status=text=>{$('status').textContent=text;};
  const factories=['createContour3D','createContourUVUnwrap','createContourSymmetry','createContourCheck','createContourSilhouetteMatch','createContourCharacterVolumes','createContourPrimitiveAssembly','createContourPrimitives','createContourHierarchy','createContourBoundaryGuides','createContourSurfaceFit','createContourCurvatureNetwork','createContourStructureGrid','createContourFeaturePatches','createContourProfileSurface','createContourFaceTemplate','createContourCSISurface','createContourTextureTransfer'];
  function workerSource(){
    return [...factories,'createContourUniversalRepair','createContourCSIPartition','createContourLowBudget','createContourLowSourceRepair','createContourGuidedLow','createContourReferenceAssembly'].map(name=>`const ${name}=(${window[name].toString()});`).join('\n')+`
      const E=createContour3D(),T=createContourTextureTransfer(E);
      onmessage=async event=>{
        const {file,kind,budget,creaseAngle,image}=event.data,progress=text=>postMessage({progress:text});
        let model,raw;
        try{
          const parsers={obj:()=>E.parseOBJ(model),stl:()=>E.parseSTL(model),json:()=>{const value=JSON.parse(model);return value.mesh||value.source||value;}};
          model=kind==='stl'?await file.arrayBuffer():await file.text();raw=parsers[kind]();model=null;
          // 几何阶段释放逐角属性；烘焙阶段重新读取原件，避免百万面高模与拓扑缓存同时驻留。
          for(const name of ['sourceUV','sourceNormals','sourceSmoothingGroups','faceMaterials','materialLibraries'])delete raw[name];
          const result=E.processLow(raw,budget,progress,{creaseAngle});
          result.source=result.analysisSource;
          raw=null;
          postMessage({result});
          if(image&&result.levels[0].uv){
            try{progress('读取原高模UV进行颜色烘焙');model=kind==='stl'?await file.arrayBuffer():await file.text();raw=parsers[kind]();model=null;const texture=T.bake(raw,result.levels[0],image,{size:1024,padding:8,supersample:2,normalDetail:result.levels[0].mesh.assemblyReport?0:null},progress);postMessage({texture},[texture.data.buffer]);}
            catch(error){postMessage({textureError:error.message});}
          }
          postMessage({done:true});
        }catch(error){postMessage({error:error.message});}
      };`;
  }
  function buttons(){
    $('exportObj').disabled=!result;
    $('exportPack').disabled=!result;
    $('exportFour').disabled=!result;
    $('exportUV').disabled=!result?.levels[0].uv;
    for(const id of ['exportPNG','exportMTL'])$(id).disabled=!result?.levels[0].texture;
    $('uvView').disabled=!result?.levels[0].uv;
  }
  function finish(){worker?.terminate();worker=null;for(const id of ['generate','files','budget','creaseAngle'])if($(id))$(id).disabled=false;buttons();}
  function refresh(){
    // 共享查看器以显式第0档显示真正的单档数组，不伪造其他档位。
    viewer.setData(result,0);viewer.options({split:false,textured:!!result.levels[0].texture,wire:$('wire').checked,boundary:false});
    const level=result.levels[0];
    const quadRatio=level.audit.faces?(level.audit.quads/level.audit.faces*100).toFixed(1):'0.0';
    const errText=level.error?` · 误差 P95 ${(level.error.p95Relative*100).toFixed(2)}% / Max ${(level.error.maxRelative*100).toFixed(2)}%`:'';
    const badText=Number.isFinite(level.badAngleRate)?` · 畸变角 ${(level.badAngleRate*100).toFixed(1)}%`:'';
    $('summary').textContent=`${level.audit.triangles.toLocaleString()} 三角面（${level.audit.quads.toLocaleString()} 四边 / ${quadRatio}%）· ${level.audit.vertices.toLocaleString()} 顶点${badText}${errText} · ${level.uv?`${level.uv.report.islands} 个 UV 岛`:'UV 未生成'}`;
    buttons();
  }
  async function readImage(file){
    if(!file)return null;
    const bitmap=await createImageBitmap(file),canvas=document.createElement('canvas');canvas.width=bitmap.width;canvas.height=bitmap.height;
    const context=canvas.getContext('2d');context.drawImage(bitmap,0,0);bitmap.close();
    return {width:canvas.width,height:canvas.height,data:context.getImageData(0,0,canvas.width,canvas.height).data};
  }
  $('generate').addEventListener('click',async()=>{
    try{
      const files=Array.from($('files').files),models=files.filter(f=>/\.(obj|stl|json)$/i.test(f.name));
      if(models.length!==1)throw Error('请选择一个 OBJ、STL 或网格 JSON，可同时选择一张贴图。');
      const images=files.filter(f=>/\.(png|jpe?g|webp)$/i.test(f.name));if(images.length>1)throw Error('一次请选择一张颜色贴图。');
      const budget=Number($('budget').value);if(!Number.isInteger(budget)||budget<48||budget>65536)throw Error('目标三角面数须为48～65536的整数。');
      const creaseAngle=$('creaseAngle')?Number($('creaseAngle').value):35;
      if(!Number.isFinite(creaseAngle)||creaseAngle<10||creaseAngle>85)throw Error('结构硬边角度须为10～85度。');
      result=null;buttons();$('summary').textContent='正在生成…';$('warnings').textContent='';
      for(const id of ['generate','files','budget','creaseAngle'])if($(id))$(id).disabled=true;
      status('读取模型和贴图…');
      image=await readImage(images[0]);const file=models[0],kind=file.name.split('.').pop().toLowerCase();
      const url=URL.createObjectURL(new Blob([workerSource()],{type:'text/javascript'}));
      try{worker=new Worker(url);}finally{URL.revokeObjectURL(url);}
      worker.onerror=event=>{status('生成失败：'+event.message);finish();};
      worker.onmessage=event=>{
        try{
          const message=event.data;
          if(message.progress){status(message.progress);return;}
          if(message.error){status('生成失败：'+message.error);finish();return;}
          if(message.result){result=message.result;refresh();viewer.view('front');if(result.stages.uv.status==='failed')$('warnings').textContent='UV 失败，仍可导出低模：'+result.stages.uv.error;return;}
          if(message.texture){const level=result.levels[0];level.texture=message.texture;level.mesh.surfaceNormals=message.texture.surfaceNormals;if(message.texture.targetUV)level.uv=message.texture.targetUV;result.stages.texture={status:'ready'};refresh();$('warnings').textContent+=message.texture.report.paintedPixels?' 底板保留原色和金字投射，饰件使用独立玉石配色。':' 颜色投射命中 '+(message.texture.report.coverage*100).toFixed(2)+'%，抗锯齿采样 '+message.texture.report.supersample+'×。';return;}
          if(message.textureError){result.stages.texture={status:'failed',error:message.textureError};$('warnings').textContent='贴图生成失败，低模和 UV 已保留：'+message.textureError;return;}
          if(message.done){if(result?.repairReport){const r=result.repairReport;const fixed=(r.droppedNonManifoldFaces||0)+(r.splitNonManifoldVertices||0)+(r.cutOrientationConflictEdges||0);if(fixed>0)$('warnings').textContent+=` 已在工作副本修复 ${fixed} 处非流形/定向异常（${r.shellCount} 个壳体），原件未改。`;}status('通用 CSI 低模已生成。请检查结构面带、UV 和贴图效果。');finish();}
        }catch(error){status('显示结果失败：'+error.message);finish();}
      };
      worker.postMessage({file,kind,budget,creaseAngle,image});
    }catch(error){status(error.message);finish();}
  });
  function download(data,name,type='text/plain'){
    const url=URL.createObjectURL(new Blob([data],{type})),link=document.createElement('a');link.href=url;link.download=name;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
  }
  $('exportObj').onclick=()=>{if(result)download(result.levels[0].texture?T.materialOBJ(result.levels[0],'low'):E.obj(result.levels[0]),'low.obj');};
  $('exportUV').onclick=()=>{if(result?.levels[0].uv)download(T.uvSVG(result.levels[0]),'low-uv.svg','image/svg+xml');};
  $('exportMTL').onclick=()=>download('newmtl BaseColor\nKd 1 1 1\nmap_Kd low-color.png\n','low.mtl');
  $('exportPNG').onclick=()=>{const texture=result?.levels[0].texture;if(!texture)return;const canvas=document.createElement('canvas');canvas.width=texture.width;canvas.height=texture.height;canvas.getContext('2d').putImageData(new ImageData(texture.data,texture.width,texture.height),0,0);canvas.toBlob(blob=>{if(blob)download(blob,'low-color.png','image/png');});};
  function colorCanvas(texture){
    const canvas=document.createElement('canvas');canvas.width=texture.width;canvas.height=texture.height;
    canvas.getContext('2d').putImageData(new ImageData(texture.data,texture.width,texture.height),0,0);return canvas;
  }
  async function pngBytes(canvas){const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));if(!blob)throw Error('PNG编码失败');return new Uint8Array(await blob.arrayBuffer());}
  $('exportPack').onclick=async()=>{
    try{
      const snapshot=result;if(!snapshot)return;const level=snapshot.levels[0],files={};
      files['low.obj']=level.texture?T.materialOBJ(level,'low'):E.obj(level);
      if(level.uv)files['low-uv.svg']=T.uvSVG(level);
      if(level.texture){files['low.mtl']='newmtl BaseColor\nKd 1 1 1\nmap_Kd low-color.png\n';files['low-color.png']=await pngBytes(colorCanvas(level.texture));}
      files['report.json']=JSON.stringify({triangles:level.audit.triangles,geometry:level.audit,repair:snapshot.repairReport,constraints:level.mesh.guidedLowReport,assembly:level.mesh.assemblyReport,uv:level.uv?.report,texture:level.texture?.report},null,2);
      download(T.zip(files),'low-model.zip','application/zip');
    }catch(error){status('打包失败：'+error.message);}
  };
  $('exportFour').onclick=async()=>{
    let renderer;
    try{
      const snapshot=result;if(!snapshot)return;const level=snapshot.levels[0],F=createContourFourView(E);
      const mesh={...level.mesh,sourceUV:level.uv},packed=F.pack(mesh),canvas=document.createElement('canvas');canvas.width=canvas.height=1024;
      renderer=F.renderer(canvas,packed,level.texture,F.packEdges(mesh));
      const grid=document.createElement('canvas');grid.width=2048;grid.height=2144;const ctx=grid.getContext('2d');ctx.fillStyle='#ecf0e7';ctx.fillRect(0,0,grid.width,grid.height);
      for(let i=0;i<F.views.length;i++){const x=(i%2)*1024,y=Math.floor(i/2)*1072;renderer.draw(F.views[i]);ctx.drawImage(canvas,x,y+48);ctx.fillStyle='#345448';ctx.font='24px sans-serif';ctx.fillText(F.views[i].label,x+24,y+34);}
      download(await pngBytes(grid),'low-color-wire-four-views.png','image/png');
    }catch(error){status('四视图失败：'+error.message);}finally{renderer?.destroy();}
  };
  $('viewButtons').onclick=event=>{const view=event.target.dataset.view;if(view){viewer.setMode('model');viewer.view(view);}};
  $('modelView').onclick=()=>viewer?.setMode('model');$('uvView').onclick=()=>viewer?.setMode('atlas');$('wire').onchange=()=>viewer?.options({wire:$('wire').checked});
  window.addEventListener('beforeunload',()=>worker?.terminate());
  try{viewer=createMeshViewer($('viewport'),E,null,$('uvAtlas'));viewer.options({split:false,boundary:false});}
  catch(error){status('无法初始化3D视图：'+error.message);$('generate').disabled=true;}
  buttons();
})();
