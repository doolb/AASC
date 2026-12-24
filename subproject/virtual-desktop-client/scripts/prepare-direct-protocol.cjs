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
    'K4os.Compression.LZ4.dll': 'e282aadc2353b864fe95cd5fb525a1a093d99a30a5bf2530b7ab831d56179816',
    'Microsoft.Experimental.Collections.dll': 'b08d4440082ecdf267a5d4ef0a740a4a702f3cd5cf93b76fb890a888379d80ca',
    'Newtonsoft.Json.dll': '22c649f75fce5be7c7ccda8880473b634ef69ecf33f5d1ab8ad892caf47d5a07',
    'OpenTK-1.1.dll': '6f01f96719e3e380b85baeb848c5c00d1a52135887f6d76e74ec302520d56784',
    'SmartAssembly.Attributes.dll': 'd4adc548b31df544e8f69f8590491da635d680fb8a9bf782ef02100536c3e7c9',
    'VirtualDesktop.Core.dll': '74e3fc076ec8519e66b0dcbd916144daa846222a98360df05229bda87d5c4054',
    'VirtualDesktop.Interfaces.dll': 'bf2125e8e62535f080c6a99b04e79f5d82c3e7a2c3348195606d20a2e99683dd',
    'VirtualDesktop.Mobile.Shared.dll': '5220db72a0318a92ae0d40c6971659bbd6dd160a477fbb5e78931d103bc4d39e',
    'Xenko.Core.dll': '865617d9b4312e3360dcdec51cd1d0132916bd0393fed1470506f0dc59dc1e41',
    'Xenko.Core.IO.dll': 'cab542f0f8937531a4e8b02293f37e5f017dc0570ee6e9abe255bcf38ab64249',
    'Xenko.Core.Mathematics.dll': 'c2f20991cd4b69d498a08815ceb89adfe4f0cd9e2d45e5bcc71eca0dc201a7ad',
    'Xenko.Core.MicroThreading.dll': 'e6d9b63d0d7ef9d27281726599d4edae3c4bdf9daaee164475e3d3d3e53336d0',
    'Xenko.Core.Serialization.dll': '3f4a6c6ae390e7f7a8a3fd0ceedeae782e8847d498e2ec3d31de9ede762ffb05',
    'Xenko.Core.Shaders.dll': 'e40532ef22a9328fd7c3ab728f2f02d899b253b47a9e5d1f2c60f9b0ebb36376',
    'Xenko.dll': 'eba5a5b02b90ef898dacc737757a6b1dded627323f1b70c2e2911445f5898b35',
    'Xenko.Games.dll': '34065f905724ef8a2dc7092443419e4e8c3cff3785baff17acc97a8c566258ac',
    'Xenko.Graphics.dll': '466b80ec7df3aca38e085fa3fdb3517b3d53e123f28c92dffcff5c85d8ce7dc4',
    'Xenko.OpenXR.dll': '22f518fe2ddd0cb5c1bdc607af5c029da084bfb4af46f4b977f77231a1cdac66',
    'Xenko.Rendering.dll': 'e4917df77318c0ce58c34328d522aece7f39ffeda9fa30d3c1f53d921b9682fb',
    'Xenko.Shaders.dll': '3741b933f52faba42a4aabc2c81748590f3185184c8d9999bcd98257d8d3a29b',
    'Xenko.VR.dll': '08c19b091e3c6d49b11e81b57cef5d8686e26223514bb8d4cd28b766dacfbaf6'
  };
  const hash = data => crypto.createHash('sha256').update(data).digest('hex');
  if (hash(fs.readFileSync(path.join(source, 'VirtualDesktop.Net.dll'))) !== expectedNet) throw new Error('原协议程序集版本未通过审计');
  // SharedMobileSettings 的公开属性引用 Xenko.VR；缺失时 GetType 可能返回空，必须在打包时拒绝不完整来源。
  if (hash(fs.readFileSync(path.join(source, 'Xenko.VR.dll'))) !== expectedVr) throw new Error('原协议 Xenko.VR 依赖版本未通过审计');
  for (const [name, expected] of Object.entries(expectedVendor)) {
    if (hash(fs.readFileSync(path.join(source, name))) !== expected) throw new Error(`原协议程序集版本未通过审计：${name}`);
  }
  fs.mkdirSync(destination, {recursive:true});
  const names = fs.readdirSync(source).filter(name => /^(VirtualDesktop\.|Xenko(?:\.|$)|K4os\.|Newtonsoft\.|Microsoft\.Experimental\.|SmartAssembly\.)[^/]*\.dll$/.test(name)).sort();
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
