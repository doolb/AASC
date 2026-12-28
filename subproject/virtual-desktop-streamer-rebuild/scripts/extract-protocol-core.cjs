#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');

// 从已恢复的 src/VirtualDesktop.Streamer 源码中自动计算无 Windows/WPF/SharpDX/WCF 依赖的
// 原版协议栈最小传递闭包，并生成面向 .NET 10 的跨平台类库 src/VirtualDesktop.Protocol.Core/
const rootDir = path.resolve(__dirname, '..');
const srcDir = path.join(rootDir, 'src', 'VirtualDesktop.Streamer');
const outDir = path.join(rootDir, 'src', 'VirtualDesktop.Protocol.Core');
const tplDir = path.join(rootDir, 'tools', 'ProtocolCoreTemplates');
const reportPath = path.join(rootDir, 'artifacts', 'reports', 'protocol-core-extract.json');

if (!fs.existsSync(srcDir)) {
  console.error('找不到已恢复源码目录:', srcDir);
  process.exit(1);
}

const excludedPrefixes = [
  'Aasc/',
  'CSCore/',
  'Cysharp/',
  'DirectShowLib/',
  'FFmpeg/',
  'FxResources/',
  'JetBrains/',
  'K4os/',
  'MS/',
  'MediaFoundation/',
  'Microsoft/',
  'NLog/',
  'Newtonsoft/',
  'Open/',
  'Properties/',
  'ProtoBuf/',
  'SevenZip/',
  'SharpDX/',
  'SmartAssembly/',
  'SteamKit2/',
  'System/',
  'WK/',
  'VirtualDesktop/UI/',
  'VirtualDesktop/Win32/',
  'VirtualDesktop/Streamer/'
];

const excludedRootFiles = new Set([
  'Interop.cs',
  'ThisAssembly.cs',
  'ThisAssembly1.cs'
]);

const forbiddenPatterns = [
  /using\s+System\.ServiceModel\b/,
  /using\s+System\.Windows(?:\.|\s*;)/,
  /using\s+System\.Drawing\b/,
  /using\s+SharpDX\b/,
  /DllImport\(\s*"(?:user32|kernel32|Wintrust|advapi32|ole32|dxgi|d3d11|gdi32|shell32|winmm|CfgMgr32|setupapi|dwmapi|avrt|powrprof|ntdll)(?:\.dll)?"/i
];

const allowedSystemFiles = new Set([
  'System/Threading/Tasks/TaskExtensions.cs'
]);

const allowedXenkoFiles = new Set([
  'Xenko/Core/DataAliasAttribute.cs',
  'Xenko/Core/DataContractAttribute.cs',
  'Xenko/Core/DataContractIgnoreAttribute.cs',
  'Xenko/Core/DataMemberAttribute.cs',
  'Xenko/Core/DataMemberIgnoreAttribute.cs',
  'Xenko/Core/DataMemberMode.cs',
  'Xenko/Core/DataStyle.cs',
  'Xenko/Core/DataStyleAttribute.cs',
  'Xenko/Core/Interop.cs',
  'Xenko/Core/ScalarStyle.cs',
  'Xenko/Core/Utilities.cs',
  'Xenko/VR/HmdType.cs'
]);

// 扫描所有跨平台候选 .cs 文件
const fileText = new Map();
const typeToFiles = new Map();
const extMethodByNsAndName = new Map();

function walk(dir, relBase) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name === 'bin' || ent.name === 'obj' || ent.name.startsWith('_')) continue;
    const full = path.join(dir, ent.name);
    const rel = relBase ? `${relBase}/${ent.name}` : ent.name;
    if (ent.isDirectory()) {
      walk(full, rel);
      continue;
    }
    if (!ent.name.endsWith('.cs')) continue;
    if (!relBase && (excludedRootFiles.has(ent.name) || ent.name.startsWith('-PrivateImplementationDetails-'))) continue;
    if (excludedPrefixes.some(p => rel.startsWith(p)) && !allowedSystemFiles.has(rel)) continue;
    if (rel.startsWith('Xenko/')) {
      const isMath = rel.startsWith('Xenko/Core/Mathematics/') && rel !== 'Xenko/Core/Mathematics/Module.cs';
      const isAnnotations = rel.startsWith('Xenko/Core/Annotations/');
      if (!isMath && !isAnnotations && !allowedXenkoFiles.has(rel)) continue;
    }

    const txt = fs.readFileSync(full, 'utf8');
    if (forbiddenPatterns.some(rx => rx.test(txt))) continue;

    fileText.set(rel, txt);

    const baseName = ent.name.slice(0, -3);
    const addMap = (name) => {
      if (!typeToFiles.has(name)) typeToFiles.set(name, []);
      const arr = typeToFiles.get(name);
      if (!arr.includes(rel)) arr.push(rel);
      if (name.endsWith('Attribute') && name.length > 9) {
        const shortName = name.slice(0, -9);
        if (!typeToFiles.has(shortName)) typeToFiles.set(shortName, []);
        const sArr = typeToFiles.get(shortName);
        if (!sArr.includes(rel)) sArr.push(rel);
      }
    };
    addMap(baseName);
    const declRx = /\b(?:class|struct|enum|interface|delegate\s+[^\s(]+)\s+([A-Za-z_][A-Za-z0-9_]*)\b/g;
    let m;
    while ((m = declRx.exec(txt)) !== null) {
      addMap(m[1]);
    }

    // 索引扩展方法 (this ...)，以便通过 using 命名空间 + 方法名解析跨命名空间扩展调用
    const nsMatch = txt.match(/^namespace\s+([A-Za-z0-9_.]+)\s*[;{]/m);
    if (nsMatch) {
      const ns = nsMatch[1];
      const extRx = /\b([A-Za-z_][A-Za-z0-9_]*)(?:<[^>{}()]+>)?\s*\(\s*this\s+/g;
      while ((m = extRx.exec(txt)) !== null) {
        const key = `${ns}::${m[1]}`;
        if (!extMethodByNsAndName.has(key)) extMethodByNsAndName.set(key, []);
        const arr = extMethodByNsAndName.get(key);
        if (!arr.includes(rel)) arr.push(rel);
      }
    }
  }
}

walk(srcDir, '');

// 协议层核心根种子（涵盖：数据契约、Mobile/Streamer 共享配置、UDP 38850 发现、AES 流、四通道 TCP）
const seedPrefixes = [
  'VirtualDesktop/Core/',
  'VirtualDesktop/Interfaces/',
  'VirtualDesktop/Mobile/',
  'VirtualDesktop/Net/'
];
const explicitSeeds = [
  'ObfN_C295/ObfT_3DC1.cs',    // UDP 38850 RSA/AES 局域网发现服务
  'ObfN_C29D/ObfT_3DC3.cs',    // 发现配对事件参数
  'ObfN_C29402/ObfT_3DC0.cs',  // AES-CBC 无填充双向加密流
  'ObfN_0302/ObfT_3DD4.cs',    // 四通道基础 TCP 传输基类
  'ObfN_C28202/ObfT_3DE4.cs',  // 视频通道 (38830)
  'ObfN_C28C/ObfT_3DD3.cs',    // 音频通道 (38840)
  'ObfN_1F/ObfT_3DE3.cs',      // 输入/追踪通道 (38820)
  'ObfN_1C02/ObfT_3DB4.cs',    // 客户端实际发送的是 FrameData，内部包含输入状态
  'ObfN_C28B/ObfT_3DA1.cs',    // 原版输入状态结构
  'ObfN_0F/ObfT_3D9D.cs'       // 原版共享输入/震动记录结构
];

const queue = [];
for (const rel of fileText.keys()) {
  if (seedPrefixes.some(p => rel.startsWith(p))) queue.push(rel);
}
for (const rel of explicitSeeds) {
  if (fileText.has(rel)) queue.push(rel);
  else console.warn('[extract-protocol-core] 警告：显式种子被过滤或缺失:', rel);
}

// 额外排除 VirtualDesktop/Core 中仅限 Windows Process/Priority 的非协议文件
const skipSeeds = new Set([
  'VirtualDesktop/Core/CurrentProcess.cs',
  'VirtualDesktop/Core/PriorityScheduler.cs'
]);

const closure = new Set();
const identRx = /\b[A-Za-z_][A-Za-z0-9_]{2,}\b/g;

while (queue.length > 0) {
  const cur = queue.pop();
  if (closure.has(cur) || skipSeeds.has(cur)) continue;
  const txt = fileText.get(cur);
  if (!txt) continue;
  closure.add(cur);

  // 收集本文件 using 的命名空间以便精确消歧同名类型（如 ObfT_* 均全局唯一）
  const usings = new Set();
  for (const um of txt.matchAll(/^using\s+([A-Za-z0-9_.]+)\s*;/gm)) {
    usings.add(um[1]);
  }
  const nsMatch = txt.match(/^namespace\s+([A-Za-z0-9_.]+)\s*[;{]/m);
  if (nsMatch) {
    const parts = nsMatch[1].split('.');
    for (let i = 1; i <= parts.length; i++) {
      usings.add(parts.slice(0, i).join('.'));
    }
  }

  let m;
  identRx.lastIndex = 0;
  while ((m = identRx.exec(txt)) !== null) {
    const id = m[0];
    const cands = typeToFiles.get(id);
    if (cands) {
      for (const c of cands) {
        if (closure.has(c) || skipSeeds.has(c)) continue;
        if (cands.length === 1) {
          queue.push(c);
        } else {
          // 多候选时按命名空间前缀匹配，避免误拉入无关重名类型
          const dirNs = path.dirname(c).replace(/\//g, '.');
          if (usings.has(dirNs)) queue.push(c);
        }
      }
    }
    for (const u of usings) {
      const extCands = extMethodByNsAndName.get(`${u}::${id}`);
      if (!extCands) continue;
      for (const c of extCands) {
        if (!closure.has(c) && !skipSeeds.has(c)) queue.push(c);
      }
    }
  }
}

// 写出目标目录
fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });

const sortedFiles = Array.from(closure).sort();
const winWarnings = [];

for (const rel of sortedFiles) {
  let content = fileText.get(rel);
  // .NET 10 跨平台最小适配：移除已废弃的 [HandleProcessCorruptedStateExceptions] 或不可用 Windows 命名空间
  content = content.replace(/^\s*\[HandleProcessCorruptedStateExceptions\]\s*\r?\n/gm, '');
  if (rel === 'Xenko/Core/Utilities.cs') {
    content = content
      .replace(/^using Xenko\.Core\.Native;\r?\n/m, 'using System.Threading;\n')
      .replace(/\bNativeInvoke\.Sleep\(/g, 'Thread.Sleep(');
  }
  if (rel === 'System/Threading/Tasks/TaskExtensions.cs') {
    content = content.replace(/\bpublic static class TaskExtensions\b/, 'public static class VirtualDesktopTaskExtensions');
  }
  // 只在生成目录适配恢复源码，原版 net471 保持原样。关键落点变化必须使构建失败。
  const adapt = (pattern, replacement) => {
    const updated = content.replace(pattern, replacement);
    if (updated === content) throw new Error('协议适配位置已变化：' + rel);
    content = updated;
  };
  switch (rel) {
    case 'ObfN_1002/ObfT_3DC4.cs':
      adapt('private readonly Platform ObfF_14BCF;', 'private readonly Platform ObfF_14BCF;\n\tpublic System.Net.IPAddress PeerAddress { get; internal set; }');
      break;
    case 'ObfN_03/ObfT_3DF4.cs':
      // .NET 10 在仅 IPv4 的 Windows 网卡上抛异常，网卡也可能在枚举和读取期间消失。
      adapt('IPv6InterfaceProperties pv6InterfaceProperties = networkInterface.GetIPProperties()?.GetIPv6Properties();',
        'IPv6InterfaceProperties pv6InterfaceProperties;\n\t\t\t\ttry { if (!networkInterface.Supports(NetworkInterfaceComponent.IPv6)) continue; pv6InterfaceProperties = networkInterface.GetIPProperties()?.GetIPv6Properties(); }\n\t\t\t\tcatch (NetworkInformationException) { continue; }');
      break;
    case 'ObfN_C295/ObfT_3DC1.cs':
      adapt('udpClient.Client.Bind(ObfF_14BC0);', 'udpClient.Client.Bind(new IPEndPoint(ObfF_14BC0.Address, DiscoveryPort));');
      adapt('udpClient.JoinMulticastGroup(*(int*)ptr, ObfF_14BBF.Address);', 'try { udpClient.JoinMulticastGroup(*(int*)ptr, ObfF_14BBF.Address); } catch (SocketException) { /* 指定接口不支持组播时保留双栈单播。 */ }');
      adapt('private UdpClient ObfF_14BC4;', 'private UdpClient ObfF_14BC4;\n\tinternal int DiscoveryPort { get; set; } = 38850;\n\tinternal TaskCompletionSource Listening { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);');
      adapt('byte[] src = default(byte[]);', 'Listening.TrySetResult();\n\t\tbyte[] src = default(byte[]);');
      adapt('new ObfT_3DC4(platform, ((bool*)ptr)[12])', 'new ObfT_3DC4(platform, ((bool*)ptr)[12]) { PeerAddress = remoteEndPoint.Address }');
      adapt('public void ObfM_213D0(', 'public Task ObfM_213D0(');
      adapt('Task.Factory.StartNew(delegate', 'return Task.Factory.StartNew(delegate');
      break;
    case 'ObfN_0302/ObfT_3DD4.cs':
      adapt('private TcpClient ObfF_14C76;', 'private TcpClient ObfF_14C76;\n\tinternal IPAddress ExpectedPeer { get; set; }');
      adapt('Task<TcpClient> task = P_1.Task;', 'if (ExpectedPeer != null && (P_0.Client.RemoteEndPoint is not IPEndPoint remote || !remote.Address.MapToIPv6().Equals(ExpectedPeer.MapToIPv6()))) { P_0.Dispose(); P_1.TrySetException(new IOException("peer_mismatch")); return; }\n\t\tTask<TcpClient> task = P_1.Task;');
      break;
    case 'VirtualDesktop/Net/NetMessagingClient.cs':
      // 恢复代码只读一次 5 字节包头，TCP 短读时误判，且正文中断时会空转。
      adapt('NetMessage.ObfM_21482(', 'Aasc.VirtualDesktop.Host.OriginalWire.ReadControlAsync(');
      break;
    case 'ObfN_C28202/ObfT_3DE4.cs':
      // 兼容格式仅发送前缀，但原方法会把整个新格式结构写入缓冲。
      adapt('ObfF_14CD7.ObfM_2111E(num);', 'ObfF_14CD7.ObfM_2111E(MarshalHelper.ObfM_21109<ObfT_3DEA>() + 1);');
      break;
  }
  // 记录是否残留任何 DllImport（便于审计）
  if (/\[DllImport\b/.test(content)) winWarnings.push(rel);

  const dst = path.join(outDir, rel);
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.writeFileSync(dst, content, 'utf8');
}

// 复制模板文件（csproj、HostBackends.cs、UnifiedProtocolHost.cs）
if (fs.existsSync(tplDir)) {
  for (const ent of fs.readdirSync(tplDir, { withFileTypes: true })) {
    if (ent.isFile()) {
      fs.copyFileSync(path.join(tplDir, ent.name), path.join(outDir, ent.name));
    }
  }
}

const byTop = {};
for (const f of sortedFiles) {
  const top = f.split('/')[0];
  byTop[top] = (byTop[top] || 0) + 1;
}

const report = {
  extractedAtUtc: new Date().toISOString(),
  sourceDir: srcDir,
  outputDir: outDir,
  extractedFileCount: sortedFiles.length,
  dllImportFiles: winWarnings,
  byTopDirectory: byTop,
  files: sortedFiles
};
fs.mkdirSync(path.dirname(reportPath), { recursive: true });
fs.writeFileSync(reportPath, JSON.stringify(report, null, 2), 'utf8');

console.log(`[extract-protocol-core] 完成: 抽取纯托管跨平台协议文件=${sortedFiles.length}, 残留DllImport=${winWarnings.length}`);
for (const [k, v] of Object.entries(byTop).sort((a, b) => b[1] - a[1]).slice(0, 15)) {
  console.log(`  ${k}: ${v}`);
}
if (winWarnings.length > 0) {
  console.log('  [注意 DllImport 文件]:', winWarnings.join(', '));
}
