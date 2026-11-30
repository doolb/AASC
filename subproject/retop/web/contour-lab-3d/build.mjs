import {readFile,writeFile,mkdir} from 'node:fs/promises';
import path from 'node:path';import {fileURLToPath} from 'node:url';
const root=path.dirname(fileURLToPath(import.meta.url));let html=await readFile(path.join(root,'index.html'),'utf8');
html=html.replace('<link rel="stylesheet" href="styles.css">','<style>'+await readFile(path.join(root,'styles.css'),'utf8')+'</style>');
const reference=await readFile(path.join(root,'reference/shoulder.json'),'utf8');
html=html.replace('<script src="engine.js"></script>','<script>window.CONTOUR3D_REFERENCE='+reference.replaceAll('<','\\u003c')+';</script><script>'+ (await readFile(path.join(root,'engine.js'),'utf8')).replaceAll('</script','<\\/script')+'</script>');
for(const name of ['uv-unwrap','symmetry','character-volumes','primitive-assembly','primitives','hierarchy','boundary-guides','surface-fit','curvature-network','structure-grid','feature-patches','profile-surface','face-template','csi-surface','manual-model','contour-check','silhouette-match','viewer','manual-ui','texture-transfer','app'])html=html.replace('<script src="'+name+'.js"></script>','<script>'+(await readFile(path.join(root,name+'.js'),'utf8')).replaceAll('</script','<\\/script')+'</script>');
await mkdir(path.join(root,'dist'),{recursive:true});await writeFile(path.join(root,'dist/index.html'),html);console.log('Built standalone Contour Lab 3D:',Buffer.byteLength(html),'bytes');
// 简化入口独立内联依赖，可直接打开，不携带肩甲示例数据。
let lowHTML=await readFile(path.join(root,'low-only.html'),'utf8');
for(const match of [...lowHTML.matchAll(/<script src="([\w-]+\.js)"><\/script>/g)]){
  const code=await readFile(path.join(root,match[1]),'utf8');
  lowHTML=lowHTML.replace(match[0],()=>'<script>'+code.replaceAll('</script','<\\/script')+'</script>');
}
await writeFile(path.join(root,'dist/low-only.html'),lowHTML);
console.log('Built standalone low-only:',Buffer.byteLength(lowHTML),'bytes');
// 原模型四视图工具仅内联解析器和轻量截图模块，不引入减面界面。
let fourHTML=await readFile(path.join(root,'four-view.html'),'utf8');
for(const match of [...fourHTML.matchAll(/<script src="([\w-]+\.js)"><\/script>/g)]){
  const code=await readFile(path.join(root,match[1]),'utf8');
  fourHTML=fourHTML.replace(match[0],()=>'<script>'+code.replaceAll('</script','<\\/script')+'</script>');
}
await writeFile(path.join(root,'dist/four-view.html'),fourHTML);
console.log('Built standalone four-view:',Buffer.byteLength(fourHTML),'bytes');
