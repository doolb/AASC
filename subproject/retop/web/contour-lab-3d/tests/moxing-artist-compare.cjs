/* 制作流程之外的美术验收：同一相机比较LOW与独立重建结果。 */
const fs=require('fs'),path=require('path'),{pathToFileURL}=require('url'),puppeteer=require('puppeteer');
const root=path.resolve(__dirname,'../../../artifacts/moxing-artist-rebuild-2026-11-27'),assets=process.argv[2],mode=process.argv[3]||'gray';
(async()=>{
 const browser=await puppeteer.launch({headless:true,executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',args:['--enable-unsafe-swiftshader']});
 try{
  const page=await browser.newPage();await page.goto(pathToFileURL(path.resolve(__dirname,'../dist/four-view.html')).href,{timeout:120000});
  const models=[['artist',path.join(assets,'LOW.obj'),path.join(root,'artist.png')],['baseline',path.join(root,'baseline/retop-low.obj'),path.join(root,'baseline/retop-low-basecolor.png')],['candidate',path.join(root,'candidate/retop-low.obj'),path.join(root,'candidate/retop-low-basecolor.png')]];
  for(const [name,obj,png]of models){
   if(mode==='color'&&!fs.existsSync(png)){console.log('贴图尚未就绪，跳过',name);continue;}
   const outputs=await page.evaluate(async({obj,image,mode})=>{
    const E=createContour3D(),F=createContourFourView(E),mesh=E.parseOBJ(obj),packed=F.pack(mesh),canvas=document.createElement('canvas');canvas.width=canvas.height=1000;
    let pixels=null;if(image){const img=new Image();img.src=image;await img.decode();const c=document.createElement('canvas');c.width=img.width;c.height=img.height;const ctx=c.getContext('2d');ctx.drawImage(img,0,0);pixels={width:c.width,height:c.height,data:ctx.getImageData(0,0,c.width,c.height).data};}
    // 各模型归一化到相同高度，使用固定相机范围，避免包围盒对角线不同导致比较缩放不同。
    const sourceBounds=packed.sourceBounds,ratio=sourceBounds.diagonal/(sourceBounds.hi[1]-sourceBounds.lo[1]);
    for(let i=0;i<packed.data.length;i+=8)for(let k=0;k<3;k++)packed.data[i+k]*=ratio;
    packed.bounds={lo:[-.52,-.5,-.3],hi:[.52,.5,.3]};
    const edges=mode==='wire'?F.packEdges(mesh):null;if(edges)for(let i=0;i<edges.length;i++)edges[i]*=ratio;
    const renderer=F.renderer(canvas,packed,pixels,edges),out={};
    try{for(const view of F.views){renderer.draw(view);out[view.id]=canvas.toDataURL().split(',')[1];}}finally{renderer.destroy();}return out;
   },{obj:fs.readFileSync(obj,'utf8'),image:mode==='color'?'data:image/png;base64,'+fs.readFileSync(png).toString('base64'):null,mode});
   for(const [view,base64]of Object.entries(outputs))fs.writeFileSync(path.join(root,`${name}-${mode}-${view}.png`),Buffer.from(base64,'base64'));
  }
  console.log('PASS 实际OBJ三列四视图',mode);
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
