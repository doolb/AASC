const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
// 仅使用用户已有的协议程序集；不复制 Android 系统库或覆盖 .NET 系统程序集。
try {
  const root = path.resolve(__dirname, '..');
  const source = process.env.VD_LAN_ASSEMBLIES || path.join(root, 'artifacts/android-vendor');
  const destination = path.join(root, 'artifacts/direct-protocol');
  const expectedNet = 'afc3e72f4779c9d5279dc9c410e064c9b09d681a670984e0e5d6b795b05b3313';
  const expectedVr = '08c19b091e3c6d49b11e81b57cef5d8686e26223514bb8d4cd28b766dacfbaf6';
  const expectedVendor = {
    'VirtualDesktop.Core.dll': '74e3fc076ec8519e66b0dcbd916144daa846222a98360df05229bda87d5c4054',
    'VirtualDesktop.Interfaces.dll': 'bf2125e8e62535f080c6a99b04e79f5d82c3e7a2c3348195606d20a2e99683dd',
    'VirtualDesktop.Mobile.Shared.dll': '5220db72a0318a92ae0d40c6971659bbd6dd160a477fbb5e78931d103bc4d39e'
  };
  const hash = data => crypto.createHash('sha256').update(data).digest('hex');
  if (hash(fs.readFileSync(path.join(source, 'VirtualDesktop.Net.dll'))) !== expectedNet) throw new Error('原协议程序集版本未通过审计');
  // SharedMobileSettings 的公开属性引用 Xenko.VR；缺失时 GetType 可能返回空，必须在打包时拒绝不完整来源。
  if (hash(fs.readFileSync(path.join(source, 'Xenko.VR.dll'))) !== expectedVr) throw new Error('原协议 Xenko.VR 依赖版本未通过审计');
  for (const [name, expected] of Object.entries(expectedVendor)) {
    if (hash(fs.readFileSync(path.join(source, name))) !== expected) throw new Error(`原协议程序集版本未通过审计：${name}`);
  }
  fs.mkdirSync(destination, {recursive:true});
  const names = fs.readdirSync(source).filter(name => name === 'Xenko.VR.dll' || /^(VirtualDesktop\.|Xenko\.Core|K4os\.|Newtonsoft\.|Microsoft\.Experimental\.|SmartAssembly\.)[^/]*\.dll$/.test(name)).sort();
  const manifest = {};
  for (const name of names) {
    const origin=path.join(source,name);
    if(!fs.lstatSync(origin).isFile())throw new Error('协议源必须为普通文件');
    const data=fs.readFileSync(origin);manifest[name]=hash(data);fs.writeFileSync(path.join(destination,name),data);
  }
  for(const name of fs.readdirSync(destination)) {
    if(name.endsWith('.dll') && !Object.hasOwn(manifest,name))throw new Error('协议准备目录存在非清单 DLL：'+name);
  }
  fs.writeFileSync(path.join(destination,'protocol-manifest.json'),JSON.stringify(manifest,null,2));
  console.log('已准备原协议依赖：'+names.length+' 个程序集');
} catch(error) { console.error(error.message);process.exitCode=1; }
