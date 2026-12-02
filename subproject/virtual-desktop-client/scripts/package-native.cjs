const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const {spawnSync}=require('node:child_process');
// 每次使用全新目录，防止旧WebView2/网页资源混入原生客户端发行包。
const root=path.resolve(__dirname,'..');const output=fs.mkdtempSync(path.join(root,'artifacts/native-ui-'));
const prepare=spawnSync(process.execPath,['scripts/prepare-direct-protocol.cjs'],{cwd:root,stdio:'inherit'});
if(prepare.status!==0)process.exit(prepare.status||1);
// 真实加载协议设置类型，避免遗漏的间接依赖进入发行包。
const protocol=spawnSync('dotnet',['run','--project','tests/ProtocolDependenciesSmoke/ProtocolDependenciesSmoke.csproj','-c','Release','--','artifacts/direct-protocol'],{cwd:root,stdio:'inherit'});
if(protocol.status!==0)process.exit(protocol.status||1);
const result=spawnSync('dotnet',['publish','src/Client.Wpf/Client.Wpf.csproj','-c','Release','-r','win-x64','--self-contained','true','-o',output],{cwd:root,stdio:'inherit'});
if(result.status!==0)process.exit(result.status||1);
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
const manifest={version,files};fs.writeFileSync(path.join(output,'native-manifest.json'),JSON.stringify(manifest,null,2));
fs.mkdirSync(path.join(root,'artifacts/ui-review'),{recursive:true});fs.writeFileSync(path.join(root,'artifacts/ui-review/native-package.json'),JSON.stringify({directory:output,version,files:files.length,bytes:files.reduce((total,file)=>total+file.bytes,0)},null,2));
console.log(JSON.stringify({directory:output,version,files:files.length}));
