#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

// 从反编译导出目录生成可重复的 src/VirtualDesktop.Streamer 工作工程
// 参数：
//   --source=ilspy9-preprocessed | dnspy-sdk（默认 ilspy9-preprocessed）
//   --mode=baseline | nugets（默认 baseline）
const rootDir = path.resolve(__dirname, '..');
const sourceArg = process.argv.find(a => a.startsWith('--source=')) || '--source=ilspy9-preprocessed';
const modeArg = process.argv.find(a => a.startsWith('--mode=')) || '--mode=baseline';
const sourceName = sourceArg.split('=')[1];
const mode = modeArg.split('=')[1];

const decompiledDir = path.join(rootDir, 'artifacts', 'decompiled', sourceName);
const dnspyDir = path.join(rootDir, 'artifacts', 'decompiled', 'dnspy-sdk');
const workDir = path.join(rootDir, 'src', 'VirtualDesktop.Streamer');

const { originalFile } = require('./dependency-folder.cjs');

const origExe = originalFile(rootDir);
if (!fs.existsSync(decompiledDir)) {
  console.error('找不到反编译导出目录:', decompiledDir);
  process.exit(1);
}

console.log(`[restore-dependencies] 源=${sourceName}, 模式=${mode}, 同步 -> ${workDir}`);
fs.rmSync(workDir, { recursive: true, force: true });
fs.mkdirSync(workDir, { recursive: true });

if (process.platform !== 'win32') {
  execFileSync('cp', ['-a', decompiledDir + '/.', workDir], { stdio: 'inherit' });
} else {
  fs.cpSync(decompiledDir, workDir, { recursive: true });
}

// 如果存在 dnSpyEx 还原的 16 个 WPF XAML，保留在 _DnSpyXamlReference 便于查阅/后续编辑
if (fs.existsSync(dnspyDir)) {
  const xamlRefDir = path.join(workDir, '_DnSpyXamlReference');
  fs.mkdirSync(xamlRefDir, { recursive: true });
  const copyXamls = (dir, relBase) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      const rel = relBase ? path.join(relBase, ent.name) : ent.name;
      if (ent.isDirectory()) copyXamls(full, rel);
      else if (ent.name.toLowerCase().endsWith('.xaml')) {
        const dst = path.join(xamlRefDir, rel);
        fs.mkdirSync(path.dirname(dst), { recursive: true });
        fs.copyFileSync(full, dst);
      }
    }
  };
  copyXamls(dnspyDir, '');
}

// 从原版 EXE 提取精确的原始二进制嵌入资源（含 VirtualDesktop.Streamer.g.resources / MipmapCS.cso / ObfResources.resources）
const resExtractDir = path.join(workDir, '_EmbeddedOrigResources');
fs.mkdirSync(resExtractDir, { recursive: true });
const resExtractorProj = path.join(rootDir, 'tools', 'ResourceRecovery', 'ResourceRecovery.csproj');
const resExtractorDll = path.join(rootDir, 'tools', 'ResourceRecovery', 'bin', 'Release', 'net10.0', 'ResourceRecovery.dll');
const resManifestPath = path.join(resExtractDir, 'resources-manifest.json');
execFileSync('dotnet', ['build', resExtractorProj, '-c', 'Release', '-v', 'quiet'], { stdio: 'inherit' });
execFileSync('dotnet', [resExtractorDll, origExe, resExtractDir, resManifestPath], { stdio: 'inherit' });

// 递归收集工作目录下所有 .cs 文件
const allCs = [];
const walkCs = (dir, relBase) => {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name === 'bin' || ent.name === 'obj' || ent.name.startsWith('_')) continue;
    const full = path.join(dir, ent.name);
    const rel = relBase ? `${relBase}/${ent.name}` : ent.name;
    if (ent.isDirectory()) walkCs(full, rel);
    else if (ent.name.endsWith('.cs')) allCs.push(rel);
  }
};
walkCs(workDir, '');
allCs.sort();

let nugetPackages = [
  { id: 'Microsoft.NETFramework.ReferenceAssemblies.net471', version: '1.0.3', privateAssets: 'all' },
  { id: 'Microsoft.Win32.Registry', version: '5.0.0' }
];
let excludedPrefixes = [];

if (mode === 'nugets') {
  excludedPrefixes = [
    'SteamKit2/',
    'ProtoBuf/',
    'NLog/',
    'Newtonsoft/',
    'K4os/',
    'Open/',
    'Cysharp/',
    'DirectShowLib/',
    'MediaFoundation/',
    'WK/',
    'SevenZip/',
    'JetBrains/',
    'CSCore/',
    'FFmpeg/',
    'FxResources/',
    'System/SR',
    'System/Number1.cs',
    'System/ThrowHelper.cs',
    'System/Text/ValueStringBuilder.cs',
    'System/Linq/ImmutableArrayExtensions.cs',
    'System/Collections/HashHelpers.cs',
    'System/Collections/ThrowHelper.cs',
    'System/Runtime/InteropServices/MemoryMarshal.cs',
    'System/Runtime/InteropServices/SequenceMarshal.cs',
    'System/Runtime/InteropServices/ImmutableCollectionsMarshal.cs',
    'System/Buffers/',
    'System/Collections/Immutable/',
    'System/Collections/Frozen/',
    'System/IO/Hashing/',
    'System/Memory',
    'System/ReadOnlyMemory',
    'System/ReadOnlySpan',
    'System/Span',
    'System/SequencePosition',
    'System/MemoryExtensions',
    'System/Numerics/Vector',
    'System/Numerics/Hashing/',
    'System/Runtime/CompilerServices/Unsafe',
    'System/HashCode'
  ];
  nugetPackages.push(
    { id: 'SteamKit2', version: '2.3.0' },
    { id: 'protobuf-net', version: '3.2.30' },
    { id: 'NLog', version: '5.3.4' },
    { id: 'Newtonsoft.Json', version: '13.0.3' },
    { id: 'K4os.Compression.LZ4', version: '1.3.8' },
    { id: 'Open.NAT', version: '2.1.0' },
    { id: 'ZString', version: '2.6.0' },
    { id: 'DirectShowLib', version: '1.0.0' },
    { id: 'MediaFoundation', version: '3.1.0' },
    { id: 'SharpClipboard', version: '3.5.2' },
    { id: 'CSCore', version: '1.2.1.2' },
    { id: 'FFmpeg.AutoGen', version: '7.0.0' },
    { id: 'System.Buffers', version: '4.5.1' },
    { id: 'System.Memory', version: '4.5.5' },
    { id: 'System.Numerics.Vectors', version: '4.5.0' },
    { id: 'System.Runtime.CompilerServices.Unsafe', version: '6.0.0' },
    { id: 'System.Collections.Immutable', version: '8.0.0' },
    { id: 'System.IO.Hashing', version: '8.0.0' },
    { id: 'Microsoft.Bcl.HashCode', version: '1.1.1' }
  );
}

const keptCompiles = allCs.filter(rel => {
  if (rel === '-Module-.cs') return false;
  if (excludedPrefixes.some(p => rel.startsWith(p))) return false;
  return true;
});

// 注入恢复的 <Module>..cctor 引导文件与 Plugin.Host 强类型元数据桥（确保 SharpDX/Xenko 初始化及 Plugin.Host 兼容）
const modInitTpl = path.join(rootDir, 'tools', 'SourceRecovery', 'Templates', 'ModuleInitBootstrap.cs');
if (fs.existsSync(modInitTpl)) {
  fs.copyFileSync(modInitTpl, path.join(workDir, '_ModuleInitBootstrap.cs'));
  keptCompiles.push('_ModuleInitBootstrap.cs');
}
const rebuildMetaTpl = path.join(rootDir, 'tools', 'SourceRecovery', 'Templates', 'RebuildMetadataV1.cs');
if (fs.existsSync(rebuildMetaTpl) && keptCompiles.includes('Aasc/Streamer/PluginEncoderV1.cs')) {
  fs.copyFileSync(rebuildMetaTpl, path.join(workDir, '_RebuildMetadataV1.cs'));
  keptCompiles.push('_RebuildMetadataV1.cs');
}

const pkgXml = nugetPackages.map(p =>
  p.privateAssets
    ? `    <PackageReference Include="${p.id}" Version="${p.version}" PrivateAssets="${p.privateAssets}" />`
    : `    <PackageReference Include="${p.id}" Version="${p.version}" />`
).join('\n');

const compileXml = keptCompiles.map(c => `    <Compile Include="${c}" />`).join('\n');

const resManifest = JSON.parse(fs.readFileSync(resManifestPath, 'utf8'));
const seenLogical = new Set();
const binResXmlLines = [];
for (const item of resManifest) {
  if (mode === 'nugets') {
    if (item.logicalName.startsWith('FxResources.')) continue;
    if (item.logicalName.startsWith('WK.Libraries.')) continue;
    if (item.logicalName.startsWith('ILLink.')) continue;
  }
  if (seenLogical.has(item.logicalName)) continue;
  seenLogical.add(item.logicalName);
  binResXmlLines.push(`    <EmbeddedResource Include="_EmbeddedOrigResources/${item.fileName}" LogicalName="${item.logicalName}" />`);
}

// 找到 ico 和 manifest
const appIcon = fs.existsSync(path.join(workDir, 'app.ico'))
  ? 'app.ico'
  : (fs.existsSync(path.join(workDir, 'VirtualDesktop.Streamer.ico')) ? 'VirtualDesktop.Streamer.ico' : '');
const appManifest = fs.existsSync(path.join(workDir, 'app.manifest')) ? 'app.manifest' : '';

const newCsproj = `<Project Sdk="Microsoft.NET.Sdk">
  <PropertyGroup>
    <OutputType>WinExe</OutputType>
    <RootNamespace>VirtualDesktop.Streamer</RootNamespace>
    <AssemblyName>VirtualDesktop.Streamer</AssemblyName>
    <TargetFramework>net471</TargetFramework>
    <PlatformTarget>x64</PlatformTarget>
    <LangVersion>12.0</LangVersion>
    <AllowUnsafeBlocks>true</AllowUnsafeBlocks>
    <GenerateAssemblyInfo>false</GenerateAssemblyInfo>
    <EnableDefaultItems>false</EnableDefaultItems>
    <AutoGenerateBindingRedirects>true</AutoGenerateBindingRedirects>
${appManifest ? `    <ApplicationManifest>${appManifest}</ApplicationManifest>\n` : ''}${appIcon ? `    <ApplicationIcon>${appIcon}</ApplicationIcon>\n` : ''}    <StartupObject>VirtualDesktop.Streamer.App</StartupObject>
    <NoWarn>$(NoWarn);CS0162;CS0164;CS0168;CS0169;CS0219;CS0414;CS0618;CS0649;CS1591;CS8981;MSB3277</NoWarn>
  </PropertyGroup>

  <ItemGroup>
${pkgXml}
  </ItemGroup>

  <ItemGroup>
    <Reference Include="Accessibility" />
    <Reference Include="Microsoft.CSharp" />
    <Reference Include="Microsoft.VisualBasic" />
    <Reference Include="PresentationCore" />
    <Reference Include="PresentationFramework" />
    <Reference Include="PresentationFramework.Aero" />
    <Reference Include="System" />
    <Reference Include="System.Configuration" />
    <Reference Include="System.Core" />
    <Reference Include="System.Data" />
    <Reference Include="System.Design" />
    <Reference Include="System.Drawing" />
    <Reference Include="System.IO.Compression" />
    <Reference Include="System.IO.Compression.FileSystem" />
    <Reference Include="System.Net.Http" />
    <Reference Include="System.Numerics" />
    <Reference Include="System.Runtime.Serialization" />
    <Reference Include="System.Security" />
    <Reference Include="System.ServiceModel" />
    <Reference Include="System.ServiceProcess" />
    <Reference Include="System.Web.Services" />
    <Reference Include="System.Windows.Forms" />
    <Reference Include="System.Xaml" />
    <Reference Include="System.Xml" />
    <Reference Include="System.Xml.Linq" />
    <Reference Include="WindowsBase" />
    <Reference Include="WindowsFormsIntegration" />
  </ItemGroup>

  <ItemGroup>
${compileXml}
  </ItemGroup>

  <ItemGroup>
${binResXmlLines.join('\n')}
  </ItemGroup>
</Project>
`;

fs.writeFileSync(path.join(workDir, 'VirtualDesktop.Streamer.csproj'), newCsproj, 'utf8');
console.log(`[restore-dependencies] 已生成 csproj: Compile=${keptCompiles.length} (扫描总数 ${allCs.length}), BinRes=${binResXmlLines.length}`);
