// 只在出包机生成私钥。自动更新不复用 APK 或 Offline 的签名密钥。
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const key = path.join(require('node:os').homedir(), '.config/aasc/virtual-desktop/update.pem');
const pin = 'src/Shared/UpdateKey.cs';
const [platform, input, destination, explicitSerial, explicitVersion] = process.argv.slice(2);
if (platform === 'init') {
  if (fs.existsSync(pin)) throw Error('已有公钥，禁止覆盖');
  fs.mkdirSync(path.dirname(key), {recursive:true, mode:0o700});
  const {privateKey} = crypto.generateKeyPairSync('rsa', {modulusLength:3072});
  fs.writeFileSync(key, privateKey.export({type:'pkcs8', format:'pem'}), {flag:'wx', mode:0o600});
}
const secret = fs.readFileSync(key);
const pub = crypto.createPublicKey(secret).export({type:'spki',format:'der'}).toString('base64');
const source = `namespace VirtualDesktopClient.Shared;\ninternal static class UpdateKey\n{\n    internal const string Public = "${pub}";\n}\n`;
if (platform === 'init') {
  fs.writeFileSync(pin, source, {flag:'wx'});
  process.exit(0);
}
if (fs.readFileSync(pin,'utf8').trim() !== source.trim()) throw Error('签名密钥不匹配');
if (!['windows','android','vnc-lite'].includes(platform) || !destination)
  throw Error('npm run package:update -- windows|android|vnc-lite 输入目录或文件 输出目录 [serial] [version]');
const root = path.resolve(input);
const out = path.resolve(destination);
fs.mkdirSync(out,{recursive:true});
const hash = data => crypto.createHash('sha256').update(data).digest('hex');
function put(name, data) {
  const file = path.join(out,name);
  const temp = file+'.'+crypto.randomUUID();
  fs.writeFileSync(temp,data,{flag:'wx'});
  fs.renameSync(temp,file);
}
let version, serial, bytes, files = [];
if (platform === 'windows') {
  const manifest = JSON.parse(fs.readFileSync(path.join(root,'native-manifest.json')));
  ({version,serial,files} = manifest);
  if (hash(JSON.stringify(files)).slice(0,12)!==version || !files.some(f=>f.path==='VDUpdater.exe'))
    throw Error('需要含更新器的原生发行包');
  // 手工指定的包也必须满足自包含启动条件，在创建下载对象之前拒绝不完整的依赖图。
  require('./verify-native-runtime.cjs').verifyNativeRuntime(root,files);
  fs.mkdirSync(path.join(out,'objects'),{recursive:true});
  for (const file of files) {
    if (!/^[\w./ -]+$/.test(file.path) || file.path.split('/').some(p=>!p||p==='.'||p==='..'))
      throw Error(file.path);
    const data = fs.readFileSync(path.join(root,file.path));
    if (data.length!==file.bytes || hash(data)!==file.sha256) throw Error(file.path);
    put('objects/'+file.sha256,data);
  }
  // 使用固定清单，避免把目录内调试文件或用户数据带入兜底包。
  bytes = execFileSync('zip',['-q','-','-@'],{cwd:root,input:files.map(f=>f.path).join('\n')+'\nnative-manifest.json\n',maxBuffer:512*1024*1024});
} else if (platform === 'vnc-lite') {
  bytes = fs.readFileSync(root);
  if (bytes.length < 65536 || bytes[0] !== 0x4d || bytes[1] !== 0x5a)
    throw Error('无效的 Windows PE/EXE 文件');
  serial = Number(explicitSerial || 2027010201);
  version = explicitVersion || ('0.1.0-' + hash(bytes).slice(0, 8));
} else {
  const tools = process.env.ANDROID_BUILD_TOOLS || '/opt/android-sdk/build-tools/36.0.0';
  const cert = execFileSync(path.join(tools,"apksigner"),["verify","--print-certs",root],{encoding:"utf8"});
  if (!cert.includes("certificate SHA-256 digest: c83a55a60cb3a85d763c558a41c453bcf1e3d7a997b56f1cfb970daddc198cf6")) throw Error("APK 证书与既有 v4 不一致");
  const info = execFileSync(path.join(tools,'aapt'),['dump','badging',root],{encoding:'utf8'});
  const match = info.match(/^package: name='com\.aasc\.virtualdesktopclient' versionCode='(\d+)' versionName='([^']+)'/m);
  if (!match || !info.includes("'arm64-v8a'")) throw Error('APK 包名或架构错误');
  serial = Number(match[1]);
  version = match[2];
  bytes = fs.readFileSync(root);
}
if (!Number.isSafeInteger(serial) || serial<=0) throw Error('缺少版本序号');
const sha256 = hash(bytes);
const payload = Buffer.from(JSON.stringify({platform,serial,version,bytes:bytes.length,sha256,files}));
const signature = crypto.sign('sha256',payload,secret).toString('base64');
const ext = platform === 'windows' ? '.zip' : platform === 'vnc-lite' ? '.exe' : '.apk';
put(sha256 + ext, bytes);
put(platform + '-update.json', JSON.stringify({payload:payload.toString('base64'),signature}));
console.log({platform,version,serial,sha256,bytes:bytes.length});
