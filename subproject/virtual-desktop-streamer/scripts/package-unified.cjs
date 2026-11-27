const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
// 包只留在本机构建目录，清单记录每个运行文件摘要，部署端逐项复核。
const root = path.resolve(__dirname, '..');
const output = path.join(root, 'artifacts/unified-workers');
const assemblies = process.argv[2];
if (!assemblies || !fs.existsSync(path.join(assemblies, 'VirtualDesktop.Net.dll'))) throw new Error('需要用户现有的客户端程序集目录');
fs.mkdirSync(path.join(output,'assemblies'),{recursive:true});
for(const name of fs.readdirSync(assemblies))if(name.endsWith('.dll'))fs.copyFileSync(path.join(assemblies,name),path.join(output,'assemblies',name));
for(const name of ['PresentMon.exe','PresentMon-LICENSE.txt'])fs.copyFileSync(path.join(root,'../remote-gamepad/tools',name),path.join(output,'features',name));
fs.cpSync(path.join(output,'core'),path.join(output,'windows/core'),{recursive:true});
if(fs.existsSync(path.join(root,'artifacts/browser-media/BrowserMedia.exe')))fs.cpSync(path.join(root,'artifacts/browser-media'),path.join(output,'browser-media'),{recursive:true});
const files=[];
function visit(directory,prefix=''){
  for(const item of fs.readdirSync(directory,{withFileTypes:true})){
    const relative=prefix+item.name;
    if(item.isSymbolicLink())throw new Error('不能打包符号链接');
    if(item.isDirectory()){visit(path.join(directory,item.name),relative+'/');continue;}
    if(item.name==='workers-manifest.json'||item.name.endsWith('.pdb'))continue;
    const bytes=fs.readFileSync(path.join(directory,item.name));
    files.push({path:relative,bytes:bytes.length,sha256:crypto.createHash('sha256').update(bytes).digest('hex')});
  }
}
visit(output);
const digest=crypto.createHash('sha256').update(JSON.stringify(files)).digest('hex').slice(0,12);
fs.writeFileSync(path.join(output,'workers-manifest.json'),JSON.stringify({version:digest,files},null,2)+'\n');
console.log(JSON.stringify({version:digest,files:files.length,bytes:files.reduce((n,file)=>n+file.bytes,0)}));
