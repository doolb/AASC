const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const hash=(file)=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
// 仅更新已有合格补丁包中的宿主 DLL；不修改 EXE，也不改变原件版本范围。
const root=path.resolve(__dirname,'..');const directory=path.resolve(process.argv[2]||'');
const manifestPath=path.join(directory,'patch-manifest.json');const manifest=JSON.parse(fs.readFileSync(manifestPath));
if(manifest.patchVersion!==3||!manifest.mediaHooks||manifest.inputSha256!=='8412fb169f6fb2737e25a54838072dc024421232440b674bd4d130f3f5ed4a51'||hash(path.join(directory,'VirtualDesktop.Streamer.exe'))!==manifest.outputSha256)throw new Error('补丁包版本或 EXE 摘要不匹配');
for(const [name,field] of [['Host','hostSha256'],['Sdk','sdkSha256']]){
 const source=path.join(root,`src/Plugin.${name}/bin/Release/net471/Aasc.Streamer.Plugin.${name}.dll`);
 const target=path.join(directory,path.basename(source));fs.copyFileSync(source,target);manifest[field]=hash(target);
}
fs.writeFileSync(manifestPath+'.tmp',JSON.stringify(manifest,null,2)+'\n');fs.renameSync(manifestPath+'.tmp',manifestPath);
console.log(JSON.stringify({passed:true,exeUnchanged:true,host:manifest.hostSha256,sdk:manifest.sdkSha256}));
