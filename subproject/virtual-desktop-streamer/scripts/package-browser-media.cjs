const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const directory = path.resolve(__dirname, '../artifacts/browser-media');
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
// 网页专用原协议组件与媒体桥必须成套校验发布，避免新插件遇到仍固定100Mbps的旧组件。
const core = path.resolve(__dirname,'../artifacts/browser-core');
if(!fs.existsSync(path.join(core,'Client.Core.exe')))throw new Error('请先在 virtual-desktop-client 执行 publish:browser-core');
function copyCore(folder,target) {
  fs.mkdirSync(target,{recursive:true});
  for(const entry of fs.readdirSync(folder,{withFileTypes:true})) {
    if(entry.isSymbolicLink())throw new Error('网页原协议组件不允许符号链接');
    if(entry.isDirectory())copyCore(path.join(folder,entry.name),path.join(target,entry.name));
    else if(!entry.name.endsWith('.pdb'))fs.copyFileSync(path.join(folder,entry.name),path.join(target,entry.name));
  }
}
copyCore(core,path.join(directory,'core'));
// 许可与版本锁定随工作组件一起发布；主工程不收录运行时二进制。
const assets = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../tools/BrowserMedia/obj/project.assets.json')));
for (const library of Object.values(assets.libraries)) {
  if (library.type !== 'package') continue;
  for (const file of library.files.filter(name => /(^|\/)(license|copying)(\.md|\.txt)?$/i.test(name))) {
    const source = Object.keys(assets.packageFolders).map(root => path.join(root, library.path, file)).find(file => fs.existsSync(file));
    if (!source) continue;
    const target = path.join(directory, 'licenses', library.path.replaceAll('/', '-') + '-' + path.basename(file));
    fs.mkdirSync(path.dirname(target), {recursive:true});fs.copyFileSync(source, target);
  }
}
const files = [];
function visit(folder, prefix = '') {
  for (const entry of fs.readdirSync(folder, {withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name,'en'))) {
    if (entry.isSymbolicLink()) throw new Error('工作组件不允许符号链接');
    const relative = prefix + entry.name;const file = path.join(folder, entry.name);
    if (entry.isDirectory()) {visit(file, relative + '/');continue;}
    if (entry.name === 'browser-media-manifest.json' || entry.name.endsWith('.pdb')) continue;
    const bytes = fs.readFileSync(file);files.push({path:relative,bytes:bytes.length,sha256:hash(bytes)});
  }
}
visit(directory);
if (!files.some(file => file.path === 'BrowserMedia.exe')) throw new Error('请先 publish:browser-media');
const version = hash(JSON.stringify(files)).slice(0,12);
fs.writeFileSync(path.join(directory,'browser-media-manifest.json'),JSON.stringify({version,files},null,2)+'\n');
console.log(JSON.stringify({version,files:files.length,bytes:files.reduce((sum,file)=>sum+file.bytes,0)}));
