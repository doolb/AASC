const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const {spawnSync}=require('node:child_process');
// 每次使用全新目录，防止旧WebView2/网页资源混入原生客户端发行包。
const root=path.resolve(__dirname,'..');
const shaderSource=process.env.AASC_LSFG_RESOURCES;
if(!shaderSource)throw new Error('请将 AASC_LSFG_RESOURCES 指向已提取的 LS1/LSFG 着色器目录');
const shaderManifest=JSON.parse(fs.readFileSync(path.join(shaderSource,'manifest.json'),'utf8'));
if(shaderManifest.include_ls1!==true)throw new Error('着色器资源必须包含 LS1；提取时使用 --include-ls1');
const shaderCheck=spawnSync(process.execPath,['scripts/check-lsfg-resources.cjs',shaderSource],{cwd:root,stdio:'inherit'});
if(shaderCheck.error)throw shaderCheck.error;
if(shaderCheck.status!==0)process.exit(shaderCheck.status||1);
// 支持将可运行版本直接发布在工作区外，始终新建目录，避免覆盖运行中的文件。
const outputRoot=process.env.AASC_NATIVE_OUTPUT_ROOT
  ? path.resolve(process.env.AASC_NATIVE_OUTPUT_ROOT) : path.join(root,'artifacts');
fs.mkdirSync(outputRoot,{recursive:true});
const output=fs.mkdtempSync(path.join(outputRoot,'native-ui-'));
const prepare=spawnSync(process.execPath,['scripts/prepare-direct-protocol.cjs'],{cwd:root,stdio:'inherit'});
if(prepare.status!==0)process.exit(prepare.status||1);
const framegen=spawnSync(process.execPath,['scripts/build-lsfg-native.cjs'],{cwd:root,stdio:'inherit'});
if(framegen.status!==0)process.exit(framegen.status||1);
// 真实加载协议设置类型，避免遗漏的间接依赖进入发行包。
const protocol=spawnSync('dotnet',['run','--project','tests/ProtocolDependenciesSmoke/ProtocolDependenciesSmoke.csproj','-c','Release','--','artifacts/direct-protocol'],{cwd:root,stdio:'inherit'});
if(protocol.status!==0)process.exit(protocol.status||1);
// 更新器与客户端共享自包含运行时，在独立暂存目录运行。
const updater=spawnSync("dotnet",["publish","tools/VDUpdater/VDUpdater.csproj","-c","Release","-r","win-x64","--self-contained","true","-o",output],{cwd:root,stdio:"inherit"});
if(updater.status!==0)process.exit(updater.status||1);
const result=spawnSync('dotnet',['publish','src/Client.Wpf/Client.Wpf.csproj','-c','Release','-r','win-x64','--self-contained','true','-o',output],{cwd:root,stdio:'inherit'});
if(result.status!==0)process.exit(result.status||1);
// 只复制清单对应的资源，不复制原 DLL 或资源目录中的其他文件。
const shaderOutput=path.join(output,'shaders','lsfg');
fs.mkdirSync(shaderOutput,{recursive:true});
for(const name of ['manifest.json',...shaderManifest.shaders.map(item=>`${item.id}.dxbc`)]){
 const source=path.join(shaderSource,name);
 if(!fs.lstatSync(source).isFile())throw new Error('着色器必须是普通文件：'+name);
 fs.copyFileSync(source,path.join(shaderOutput,name));
}
const copiedCheck=spawnSync(process.execPath,['scripts/check-lsfg-resources.cjs',shaderOutput],{cwd:root,stdio:'inherit'});
if(copiedCheck.error)throw copiedCheck.error;
if(copiedCheck.status!==0)process.exit(copiedCheck.status||1);
const files=[];
function visit(directory,prefix=''){
 for(const item of fs.readdirSync(directory,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))){
  if(item.isSymbolicLink())throw new Error('发行包不允许符号链接');
  const relative=prefix+item.name;
  if(item.isDirectory()){visit(path.join(directory,item.name),relative+'/');continue;}
  if(item.name.endsWith('.pdb'))continue;
  if(/WebView2|(^|\/)web\//i.test(relative))throw new Error('原生客户端包包含旧网页或厂商依赖：'+relative);
  const data=fs.readFileSync(path.join(directory,item.name));files.push({path:relative,bytes:data.length,sha256:crypto.createHash('sha256').update(data).digest('hex')});
 }
}
visit(output);const version=crypto.createHash('sha256').update(JSON.stringify(files)).digest('hex').slice(0,12);
const manifest={version,serial:Date.now(),files};fs.writeFileSync(path.join(output,'native-manifest.json'),JSON.stringify(manifest,null,2));
fs.mkdirSync(path.join(root,'artifacts/ui-review'),{recursive:true});fs.writeFileSync(path.join(root,'artifacts/ui-review/native-package.json'),JSON.stringify({directory:output,version,files:files.length,bytes:files.reduce((total,file)=>total+file.bytes,0)},null,2));
console.log(JSON.stringify({directory:output,version,files:files.length}));
