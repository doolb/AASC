'use strict';
// 仅在获准的 ADB 真机上启动单次测试页共享。全程不读取剪贴板、不申请录音和悬浮权限，也不保存屏幕图像。
const assert=require('node:assert/strict');
const {randomBytes}=require('node:crypto');
const {once}=require('node:events');
const {createServer}=require('node:net');
const {createInterface}=require('node:readline');
const {open,lstat}=require('node:fs/promises');
const {setTimeout:delay}=require('node:timers/promises');
const {adb,shell,app,target,until}=require('./test-android-validation.cjs');
const {idle,current,launcher,run}=require('./test-android-idle.cjs');
const marker='files/vd-share-probe';
const local=cmd=>shell("run-as "+app+" sh -c '"+cmd+"'");
const projection=/com\.android\.systemui\/[^\s}]*MediaProjectionPermissionActivity/;
const inner=async()=>{
  const state=await shell('dumpsys window displays | grep -E "Display: mDisplayId=|mCurrentFocus="');
  return state.split('Display: mDisplayId=0')[1]?.split('Display: mDisplayId=')[0]||'';
};
const noProjection=async()=>/Media Projection:\s*null\s*$/.test(await shell('dumpsys media_projection'));
const service=async()=>/MobileShareService/.test(await shell('dumpsys activity services '+app));
async function confirmedDialog(){
  const focus=await current();
  if(!projection.test(focus)||!projection.test(await inner()))return false;
  const top=await shell('dumpsys activity activities | grep -E "mResumedActivity:|Hist #[0-9]+:|launchedFromPackage=" | head -18');
  return /MobileShareActivity/.test(top)&&/MediaProjectionPermissionActivity/.test(top)&&top.includes(app);
}
async function unused(path){
  try{await lstat(path);}
  catch(error){if(error.code==='ENOENT')return;throw error;}
  throw new Error('本轮系统共享确认已使用，停止验收');
}
function xmlButton(xml){
  assert(xml.includes('</hierarchy>'),'系统控件树不完整');
  let button=null;
  for(const m of xml.matchAll(/<node\s+([^>]+)>/g)){
    const n=Object.fromEntries(Array.from(m[1].matchAll(/([a-z-]+)="([^"]*)"/g),x=>[x[1],x[2]]));
    if(n.package!=='com.android.systemui')continue;
    if(n.checkable==='true'&&n.checked==='true')throw new Error('已有常驻授权选项，保留不动');
    if(n['resource-id']!=='android:id/button1'||n.enabled!=='true'||n.clickable!=='true'||!n.class.endsWith('Button'))continue;
    if(!/^(立即开始|现在开始|开始|START NOW|Start now|允许|立即启动)$/i.test(n.text.trim()))continue;
    const [l,t,r,b]=n.bounds.match(/\d+/g).map(Number);
    if(r-l<35||b-t<30)continue;
    assert(!button,'系统出现多个确认按钮');button=[Math.floor((l+r)/2),Math.floor((t+b)/2)];
  }
  return button;
}
async function consent(pid,onceFile){
  await until(confirmedDialog,'系统录屏确认页不在本次内屏任务上',13000);
  assert(!await service()&&await noProjection(),'授权前出现投影或服务');
  await delay(750);
  const resolution=async()=>shell('dumpsys window displays | sed -n "/Display: mDisplayId=0/,/mCurrentFocus=/p" | grep -m1 "cur="');
  const size=(await resolution()).match(/cur=(\d+)x(\d+)/);
  assert(size,'未识别内屏当前分辨率');
  // 终端必须和 /dev/tty 关联。所有解析限系统授权弹窗，输出仅包含按钮几何，不保存原始控件树。
  const xml=await adb('shell','-tt','timeout 10 uiautomator dump /dev/tty || true');
  if(!xml.includes('</hierarchy>'))console.log('系统工具返回',xml.length,'字节',/null root/i.test(xml)?'空根节点':/idle state/i.test(xml)?'持续动画':/error|exception/i.test(xml)?'系统读取失败':'未输出布局');
  const point=xmlButton(xml);
  console.log('内屏当前宽高',size[1],size[2],'系统控件树完整',xml.includes('</hierarchy>'));
  assert(point&&point[0]>0&&point[0]<Number(size[1])&&point[1]>0&&point[1]<Number(size[2]),'无法精确识别内屏单次授权按钮');
  assert((await resolution()).includes(size[0]),'设备显示方向变化');
  assert.equal(await shell('pidof '+app),pid);
  assert(await confirmedDialog()&&await noProjection(),'确认页已经变化');
  // 只在实际确认前占用本轮一次性标记。超时或断线均不自动重新点击。
  const gate=await open(onceFile,'wx',0o600);await gate.close();
  console.log('已核实内屏系统录屏授权页及独立包，单次确认');
  const then=performance.now();await shell('input','tap',...point.map(String));return then;
}
module.exports=async function checkPhone({port,create,accept,click,page,wait}){
  assert.equal(target,'192.168.1.6:5555');assert.equal(process.env.VD_MOBILE_PHONE,target);
  const onceFile=process.env.VD_SHARE_ONCE;
  assert(/^\/tmp\/vd-run\.[A-Za-z0-9]+\/mobile-authorized-[0-9]+$/.test(onceFile));
  await unused(onceFile);
  await idle({preflight:true});
  assert.equal(await local('test ! -e '+marker+' && echo fresh'),'fresh');
  const server=createServer();server.listen(0,'127.0.0.1');await once(server,'listening');
  const channel=server.address().port,nonce=randomBytes(16).toString('hex');
  const forwards=[];let stream,started=false,seeded=false,pid='',continued=0;
  const connection=once(server,'connection',{signal:AbortSignal.timeout(65000)});connection.catch(()=>{});
  try{
    for(const n of [port,channel]){
      const name='tcp:'+n;
      await adb('reverse','--no-rebind',name,name);forwards.push(name);
    }
    const token=await create();await idle();
    await local('set -C; umask 077; mkdir -p files && echo '+channel+' '+nonce+' > '+marker);seeded=true;
    assert((await inner()).includes(launcher));assert((await current()).includes(launcher));
    started=true;
    await shell('am start -W --display 0 -n '+app+'/crc6476820796901764d1.UnifiedActivity');
    pid=await shell('pidof '+app);assert(/^\d+$/.test(pid),'未找到独立包进程');
    stream=(await connection)[0];stream.setTimeout(65000,()=>stream.destroy());stream.on('error',()=>{});
    const replies=createInterface({input:stream})[Symbol.asyncIterator]();
    const next=async()=>{
      const data=await replies.next();if(data.done)throw new Error('本轮测试连接已关闭');return data.value;
    };
    assert((await next())===nonce,'无效验收挑战');
    assert((await inner()).includes(app+'/')&&(await current()).includes('MobileShareActivity'));
    stream.write(port+' '+token+'\n');
    const compare=await next();assert(/^compare \d{6}$/.test(compare));
    await accept(compare.slice(-6));
    assert((await inner()).includes('MobileShareActivity')&&(await current()).includes('MobileShareActivity'));
    stream.write('ask\n');assert((await next())==='prompt');
    const then=await consent(pid,onceFile);continued=Date.now();
    assert((await next())==='sharing','未能开始本轮共享');
    await wait('mobileState','正在接收');
    const first=Math.ceil(performance.now()-then);
    const summary=await page.evaluate(()=>{
      const canvas=document.getElementById('mobilePicture'),ctx=canvas.getContext('2d');
      const colors=[[255,0,0],[0,255,0],[0,0,255],[255,255,0]];
      const verified=colors.every((color,k)=>{
        const pixel=ctx.getImageData(Math.floor(canvas.width*(k%2?.75:.25)),Math.floor(canvas.height*(k>1?.75:.25)),1,1).data;
        return color.every((v,i)=>Math.abs(pixel[i]-v)<14);
      });
      return {w:canvas.width,h:canvas.height,verified,silent:document.getElementById('mobileCounters').textContent.includes('麦克风 0.0 秒')};
    });
    assert(summary.verified&&summary.silent&&summary.w<=240&&summary.h<=240,'测试图或录音状态不符');
    assert((await inner()).includes('MobileShareActivity')&&await service());
    assert((await shell('dumpsys media_projection')).includes(app),'投影所有者不符');
    console.log('真机回环样本 '+summary.w+'×'+summary.h+' 四色逐块通过，首帧观测上界 '+first+' ms，无音频');
    await click('mobileEnd');assert((await next())==='stopped');
    await until(async()=>await noProjection()&&!await service(),'系统投影或共享服务未回收',9000);
    console.log('接收端停止后手机系统投影和服务均已释放');
  }catch(error){
    if(pid){
      const log=await adb('logcat','-d','--pid='+pid,'-s','VDShareProbe:I').catch(()=>'');
      const failure=log.match(/failed [a-z]+ [\w]+/);if(failure)console.error(failure[0]);
    }
    throw error;
  }finally{
    stream?.destroy();server.close();
    try{
      if(started&&(!pid||await shell('pidof '+app+' || true')===pid)){
        if(!continued&&await confirmedDialog())await shell('input keyevent KEYCODE_BACK');
        await shell('am force-stop '+app);
      }
      if(seeded)await local('if test -f '+marker+' && grep -qx "'+channel+' '+nonce+'" '+marker+'; then rm '+marker+'; fi');
    }finally{
      for(const name of forwards)await adb('reverse','--remove',name);
      await delay(700);
      console.log('共享临时端口已释放，内屏回原桌面 '+(await inner()).includes(launcher)+'，投影已关闭 '+await noProjection());
    }
  }
  if(continued&&process.env.VD_PHONE_PIP===target)await run(continued);
};

// 仅传入手写节点样本。此回归不能向 ADB 发送命令，也不要求存在物理设备。
module.exports.checkGuard=async function checkGuard(){
  await assert.rejects(unused(__filename),/确认已使用/);
  const node='<node package="com.android.systemui" resource-id="android:id/button1" enabled="true" clickable="true" class="android.widget.Button" text="立即开始" bounds="[100,200][200,250]" />';
  const tree=children=>'<hierarchy>'+children+'</hierarchy>';
  assert.deepEqual(xmlButton(tree(node)),[150,225]);
  assert.throws(()=>xmlButton(node),/不完整/);
  assert.throws(()=>xmlButton(tree(node+node)),/多个/);
  assert.throws(()=>xmlButton(tree(node+'<node package="com.android.systemui" checkable="true" checked="true" />')),/常驻/);
  assert.equal(xmlButton(tree(node.replace('com.android.systemui','org.invalid'))),null);
  assert.equal(xmlButton(tree(node.replace('立即开始','取消'))),null);
  console.log('离线复核单次确认、完整控件树、按钮来源、歧义及常驻选项拒绝通过');
};
