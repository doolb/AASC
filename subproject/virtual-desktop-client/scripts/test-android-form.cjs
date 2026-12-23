'use strict';

// 仅在独立包中从设备页真实打开聚合页，所有提交均在地址、指纹或未选证书处终止，不能访问外部网络。
const assert=require('node:assert/strict');
const {setTimeout:delay}=require('node:timers/promises');
const {adb,shell,app,target,until}=require('./test-android-validation.cjs');
const {idle,current,launcher}=require('./test-android-idle.cjs');
const local=cmd=>shell("run-as "+app+" sh -c '"+cmd+"'");
async function run(){
  assert.equal(target,'192.168.1.6:5555');
  await idle();
  let started=false,pid='',seeded=false;
  try{
    await local('set -C; mkdir -p files && test ! -e files/vd-form-active && echo form > files/vd-idle-port');
    seeded=true;
    assert((await current()).includes(launcher));
    await shell('am start -W --display 0 -n '+app+'/crc6476820796901764d1.UnifiedActivity');
    started=true;pid=await shell('pidof '+app);assert(/^\d+$/.test(pid));
    const result=await until(async()=>{
      const text=await adb('logcat','-d','--pid='+pid,'-s','VDIdle:I');
      const failure=text.match(/failed form \w+/);
      if(failure)throw new Error(failure[0]);
      return text.includes('form paused')&&text;
    },'未确认聚合页失焦清除',25000);
    assert(result.includes('form opening')&&result.includes('form passed'));
    console.log('实机设备页阻止空地址直连、允许聚合，反向开关与中转互锁、无效设置、未选证书、断开与后台清除口令通过');
  }finally{
    if(started&&(!pid||await shell('pidof '+app+' || true')===pid))await shell('am force-stop '+app);
    if(seeded&&!await shell('pidof '+app+' || true')){
      await local('for name in files/vd-idle-port files/vd-form-active; do if test -f "$name" && grep -Fqx form "$name"; then rm "$name"; fi; done');
    }
    await delay(450);
    console.log('已回原桌面 '+(await current()).includes(launcher));
  }
}
run().catch(error=>{console.error(error.message.split('\n')[0].slice(0,120));process.exitCode=1;});
