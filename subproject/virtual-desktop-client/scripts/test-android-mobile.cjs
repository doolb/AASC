'use strict';
// 仅 VDValidation、独立包和 ADB 本地回环，模拟器启动时关闭摄像头和真实音频。
const assert=require('node:assert/strict');
const {spawn}=require('node:child_process');
const {once}=require('node:events');
const {setTimeout:delay}=require('node:timers/promises');
const {adb,shell,app,ensureApp,hierarchy,tap,seek,setInput,until,target}=require('./test-android-validation.cjs');
module.exports=async function testMobile({page,port,create,accept,click,wait}){
  assert.equal(target,'emulator-5580');
  assert.equal((await adb('emu','avd','name')).split(/\r?\n/)[0],'VDValidation');
  assert.equal(await shell('getprop','ro.kernel.qemu'),'1');
  assert.equal(await shell('getprop','ro.build.version.sdk'),'28');
  assert.match(await shell('wm','size'),/720x1280/);
  const address='tcp:'+port;
  const focus=()=>shell('dumpsys window windows | grep mCurrentFocus | tail -1');
  const button=async name=>tap(await seek(name,1,4));
  const fields=async()=>(await hierarchy()).filter(n=>n.class==='android.widget.EditText');
  const service=async()=>/MobileShareService/.test(await shell('dumpsys activity services '+app));
  async function picker(allow){
    const selected=await until(async()=>{
      if(!/com\.android\.systemui\/.+MediaProjectionPermissionActivity/.test(await focus()))return null;
      const xml=await adb('exec-out','uiautomator','dump','/dev/tty');
      for(const match of xml.matchAll(/<node\s+([^>]+)>/g)){
        const n=Object.fromEntries(Array.from(match[1].matchAll(/([a-z-]+)="([^"]*)"/g),x=>[x[1],x[2]]));
        if(n.package!=='com.android.systemui'||n.class!=='android.widget.Button'||n.enabled!=='true')continue;
        if(n['resource-id']!=='android:id/button'+(allow?'1':'2'))continue;
        const [l,t,r,b]=n.bounds.match(/\d+/g).map(Number);
        return [Math.floor((l+r)/2),Math.floor((t+b)/2)];
      }
    },'未出现模拟器本次系统录屏授权',25000);
    assert.match(await focus(),/com\.android\.systemui\/.+MediaProjectionPermissionActivity/);
    await shell('input','tap',...selected.map(String));await delay(1200);
    await ensureApp();
  }
  const precheck=async()=>{
    const secret=(await fields()).find(n=>n.password==='true');
    assert(secret,'缺少一次性邀请输入框');
    await tap(secret);await ensureApp();
    const token=await create();
    const writer=spawn('adb',['-s',target,'shell','-T','read value; input text "$value"'],{stdio:['pipe','ignore','ignore']});
    writer.stdin.end(token+'\n');assert.equal((await once(writer,'close'))[0],0);
    if((await shell('dumpsys input_method | grep mInputShown')).includes('mInputShown=true'))await shell('input','keyevent','4');
    await delay(600);await button('核对接收者');
    const code=await until(async()=>{
      const nodes=await hierarchy();
      for(const n of nodes){
        const matched=n.text.match(/双方核对码 (\d{6})/);
        if(matched)return matched[1];
        if(n.class==='android.widget.TextView'&&/邀请无效|已失效|加密|未同意|未通过|完整邀请|地址和有效/.test(n.text))
          throw new Error('手机未进入核对阶段 '+n.text.slice(0,36));
      }
      return null;
    },'核对页未出现',20000);
    await accept(code);
    assert(!await service(),'确认画面前不应启动服务');
    await button('确认对象，申请系统录屏');
  };
  let forwarded=false;
  try{
    await adb('reverse','--no-rebind',address,address);forwarded=true;
    await shell('am','force-stop',app);
    await shell('am','start','-W','-n',app+'/crc6476820796901764d1.UnifiedActivity');
    await delay(1600);await ensureApp();
    await button('共享本机');await delay(900);await ensureApp();
    await setInput((await fields())[0],'127.0.0.1');await setInput((await fields())[1],String(port));
    const form=await fields();
    assert.equal(form[0].text,'127.0.0.1');assert.equal(form[1].text,String(port));
    console.log('已进入独立包共享页，目标为模拟器回环');
    await precheck();await picker(false);
    assert(!await service());
    await wait('mobileState','已结束共享');
    assert((await hierarchy()).some(n=>n.text.includes('已拒绝录屏')));
    console.log('模拟器拒绝系统录屏，未启动服务，接收页回收通过');
    await precheck();
    const start=performance.now();
    await picker(true);await until(service,'前台服务未就绪');
    await wait('mobileState','正在接收');
    const first=Math.ceil(performance.now()-start);
    const result=await page.$eval('#mobilePicture',canvas=>{
      const pixels=canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data;
      const colors=new Set();
      for(let i=0;i<pixels.length;i+=188)colors.add(pixels[i]);
      return {w:canvas.width,h:canvas.height,colors:colors.size};
    });
    assert(result.w<=960&&result.h<=960&&result.w<result.h&&result.colors>4,'应有非空手机画面');
    const notices=await shell('dumpsys notification | grep '+app);
    assert(notices.includes('vd_mobile_share'));
    console.log('模拟器实际解密显示',result.w,result.h,'色阶取样',result.colors,'点击至观测首帧上界',first,'ms');
    await button('停止共享');await wait('mobileState','已结束共享');
    await until(async()=>!await service(),'停止后服务残留');
    console.log('手机主动停止，服务和接收内容回收通过');
    await precheck();await picker(true);await wait('mobileState','正在接收');
    await click('mobileEnd');await until(async()=>!await service(),'接收者停止后服务残留');
    assert(!(await shell('dumpsys media_projection | grep '+app+' || true')).includes(app));
    console.log('接收端停止，手机投影和服务释放通过');
  }finally{
    await shell('am','force-stop',app).catch(()=>{});
    if(forwarded)await adb('reverse','--remove',address);
  }
};
