/* 从原高模独立生成人物低模；美术LOW不进入制作流程。 */
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const E=require('../engine.js')(),T=require('../texture-transfer.js')(E);
const assets=process.argv[2],out=path.resolve(process.argv[3]),budget=Number(process.argv[4]||2122),mode=process.argv[5]||'geometry';
const hash=p=>crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const stamp=Date.now(),progress=s=>console.log(new Date().toISOString(),s);
try{
  fs.mkdirSync(out,{recursive:true});const sourcePath=path.join(assets,'HIgh.obj');
  const sourceHash=hash(sourcePath),source=E.parseOBJ(fs.readFileSync(sourcePath,'utf8'));
  if(mode==='geometry'){
    const cache=path.join(out,'working.json');
    let working;if(fs.existsSync(cache)){const saved=JSON.parse(fs.readFileSync(cache));if(saved.sourceHash!==sourceHash)throw Error('分析缓存与原件不符');working=saved.mesh;}
    else{const work=E.prepareWorkingSource(source,progress);working=work.source;fs.writeFileSync(cache,JSON.stringify({sourceHash,mesh:working}));}
    const mesh=E.buildCharacterCandidate(working,E.settingsFor({characterTemplate:true,lowTriangleBudget:budget}),progress);
    E.applyAutoSmooth(mesh);const level={id:'low',label:'人物低模',mesh,audit:E.audit(mesh)};
    progress('展开人物UV');level.uv=E.uvAtlas(mesh,{density:E.characterUVDensity()});
    fs.writeFileSync(path.join(out,'level.json'),JSON.stringify(level));
    fs.writeFileSync(path.join(out,'retop-low.obj'),E.obj(level));
    fs.writeFileSync(path.join(out,'geometry-report.json'),JSON.stringify({sourceHash,budget,audit:level.audit,seconds:(Date.now()-stamp)/1000},null,2));
  }else if(mode==='torso'){
    const level=JSON.parse(fs.readFileSync(path.join(out,'level.json'))),rawRoot=path.dirname(out),targetPath=path.join(out,'retop-low.rgba');
    const image={...JSON.parse(fs.readFileSync(path.join(rawRoot,'image.json'))),data:new Uint8ClampedArray(fs.readFileSync(path.join(rawRoot,'high.rgba')))};
    fs.copyFileSync(targetPath,path.join(out,'before-torso.rgba'));
    const refined=T.refineFrontColor(source,level,image,{width:2048,height:2048,data:new Uint8ClampedArray(fs.readFileSync(targetPath))},{},progress);
    fs.writeFileSync(targetPath,refined.data);
    const report=JSON.parse(fs.readFileSync(path.join(out,'report.json')));report.frontRefinement={...refined.frontRefinement,seconds:(Date.now()-stamp)/1000};
    fs.writeFileSync(path.join(out,'report.json'),JSON.stringify(report,null,2));
  }else{
    const level=JSON.parse(fs.readFileSync(path.join(out,'level.json'))),rawRoot=path.dirname(out);
    const image={...JSON.parse(fs.readFileSync(path.join(rawRoot,'image.json'))),data:new Uint8ClampedArray(fs.readFileSync(path.join(rawRoot,'high.rgba')))};
    const texture=T.bake(source,level,image,{size:2048,padding:12,supersample:2,normalDetail:.35,portraitProjection:mode==='portrait'},progress);
    level.mesh.surfaceNormals=texture.surfaceNormals;if(texture.targetUV)level.uv=texture.targetUV;
    fs.writeFileSync(path.join(out,'retop-low.rgba'),texture.data);
    fs.writeFileSync(path.join(out,'retop-low.obj'),T.materialOBJ(level,'retop-low'));
    fs.writeFileSync(path.join(out,'retop-low.mtl'),'newmtl BaseColor\nKd 1 1 1\nmap_Kd retop-low-basecolor.png\n');
    fs.writeFileSync(path.join(out,'retop-low-uv.svg'),T.uvSVG(level));
    fs.writeFileSync(path.join(out,'level.json'),JSON.stringify(level));
    const check=E.parseOBJ(fs.readFileSync(path.join(out,'retop-low.obj'),'utf8'));T.validateUV(check);
    const report={sourceHash,sourceUnchanged:hash(sourcePath)===sourceHash,artistLowUsed:false,budget,audit:E.audit(check),texture:texture.report,seconds:(Date.now()-stamp)/1000};
    fs.writeFileSync(path.join(out,'report.json'),JSON.stringify(report,null,2));
  }
  console.log('完成',mode,out,(Date.now()-stamp)/1000);
}catch(error){console.error(error.stack);process.exitCode=1;}
