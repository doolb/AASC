'use strict';
// 所有网络规则、TURN 与浏览器均在仅含虚拟接口的临时命名空间内。构建需要引用缓存，在进入命名空间前完成。
const {execFileSync,spawnSync}=require('node:child_process');
const path=require('node:path');
const fs=require('node:fs');
const os=require('node:os');
const host=path.resolve(__dirname,'../../virtual-desktop-streamer');
if(process.argv.includes('--quality')){
  process.env.VD_MEDIA_HEALTH='1';process.env.VD_MEDIA_CLIENT=process.argv.includes('--native')?'native':'web';
}
if(process.argv.includes('--ipv6'))process.env.VD_MEDIA_IPV6='1';
if(process.argv.includes('--tablet'))process.env.VD_MEDIA_TABLET='1';
if(process.argv[2]!=='--isolated'){
  if(process.platform!=='linux')throw new Error('需要 Linux 的隔离网络命名空间');
  if(process.env.VD_MEDIA_FIXTURE_BUILT!=='1'){
    execFileSync('dotnet',['build','tests/MediaRouteSmoke/MediaRouteSmoke.csproj','-c','Release'],{stdio:'inherit'});
    execFileSync('npm',['run','build:browser-media'],{cwd:host,stdio:'inherit'});
    execFileSync('dotnet',['build','tests/HostTests/HostTests.csproj','-c','Release'],{cwd:host,stdio:'inherit'});
  }
  const result=spawnSync('unshare',['--user','--map-root-user','--net','--pid','--fork','--kill-child','--mount-proc',
    process.execPath,__filename,'--isolated'],{stdio:'inherit',timeout:420000});
  if(result.error)throw result.error;
  process.exitCode=result.status??1;
}else{
  const ip=(...args)=>execFileSync('ip',args,{encoding:'utf8'});
  if(process.pid!==1||process.getuid()!==0||ip('-o','link').trim().split('\n').length!==1||!ip('-o','link','show','lo'))
    throw new Error('仅在一次性空网络命名空间内运行');
  ip('link','set','lo','up');ip('link','add','vdmedia','type','dummy');
  for(const address of ['10.254.8.1/24','10.254.8.2/24'])ip('address','add',address,'dev','vdmedia');
  if(process.env.VD_MEDIA_IPV6==='1')ip('-6','address','add','fd42:254:8::2/64','dev','vdmedia','nodad');
  ip('link','set','vdmedia','up');ip('route','add','default','dev','vdmedia');
  if(process.env.VD_MEDIA_IPV6==='1')ip('-6','route','add','default','dev','vdmedia');
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'vd-rtc-test-'));
  require('./media-route-lab.cjs')({temp,host}).catch(error=>{
    console.error(error.stack.replace(/vda1\.[\w-]+/g,'[已隐藏]'));process.exitCode=1;
  }).finally(()=>fs.rmSync(temp,{recursive:true,force:true}));
}
