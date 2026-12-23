'use strict';

// 仅限已获准、空闲的真机。使用专用验收包、大幅衰减的测试信号与回环服务。
// 不清日志、不解锁、不改系统设置、不调用剪贴板。点亮内屏必须另有本次授权。
const assert=require('node:assert/strict');
const {setTimeout:delay}=require('node:timers/promises');
const {adb,shell,app,ensureApp,until,target,fixture,trace}=require('./test-android-validation.cjs');
const activity=app+'/crc6476820796901764d1.UnifiedActivity';
const current=async()=>shell('dumpsys window windows | grep mCurrentFocus | tail -1');
const emulator=/^emulator-\d+$/.test(target);
const launcher=emulator?'launcher':'com.sec.android.app.launcher/';
const marker='files/vd-idle-port';
const local=cmd=>shell("run-as "+app+" sh -c '"+cmd+"'");
// 仅接受独立包约定的输出类别。旧回执、尚未创建音轨或无路由统一保留为未知。
function playbackOutput(value){
  if(value===undefined||value==='na')return null;
  if(!['speaker','earpiece','wired','bluetooth','hdmi','usb','other'].includes(value))throw new Error('无效输出类别');
  return value;
}
// 只在临近自动熄屏时等待一次，最长 15.8 秒。外屏保持唤醒不等于内屏有前台。
function screenBoundaryDelay(power,since){
  const timeout=Number(power.match(/mScreenOffTimeoutSetting=(\d+)/)?.[1]);
  const remaining=timeout-since;
  return timeout>0&&remaining>=0&&remaining<=15000?remaining+800:0;
}
async function idle({continueAt=0,preflight=false,rechecked=false}={}){
  if(emulator){
    assert.equal((await adb('emu','avd','name')).split(/\r?\n/)[0],'VDValidation');
    assert.equal(await shell('getprop ro.kernel.qemu'),'1');
    await shell('am force-stop '+app);
    assert.equal(await local('test ! -e '+marker+' && echo new'),'new');
    return;
  }
  assert.equal(process.env.VD_IDLE_PHONE,target,'必须显式指定已授权空闲设备');
  assert.equal(target,'192.168.1.6:5555');
  assert.equal(await shell('getprop ro.build.version.sdk'),'28');
  assert.match(await shell('pm path '+app),/base\.apk$/);
  assert((await current()).includes(launcher),'非桌面，已取消');
  const power=await shell('dumpsys power');
  // 外接屏开启时内屏可能已经熄灭。先核对其余条件，再按本次单独授权点亮内屏。
  const visible=power.includes('Display Power: state=ON');
  assert(/mWakefulness=Awake/.test(power),'系统当前没有活动显示');
  const since=Number(power.match(/mLastUserActivityTime=\d+ \((\d+) ms ago\)/)?.[1]);
  const continuing=continueAt>0&&Date.now()-continueAt<60000&&visible;
  assert(since>=120000||continuing&&since>=Date.now()-continueAt-2500,'最近有交互，已取消');
  assert((await shell('dumpsys media_projection')).trim().endsWith('null'),'存在活动投影，保留原状');
  assert(!(await shell('dumpsys window | grep isStatusBarKeyguard')).includes('isStatusBarKeyguard=true'),'设备已锁定');
  assert.match(await shell('dumpsys telephony.registry | grep mCallState='),/^(\s*mCallState=0\s*)+$/);
  assert(!/PlaybackState \{state=(3|4|5|6|8|9|10|11)\b/.test(await shell('dumpsys media_session | grep -i state= || true')));
  const players=await shell('dumpsys audio | sed "/Audio event log: playback activity/,$ d"');
  assert(players.includes('players:')&&!players.includes('state:started'),'无法确认没有播放');
  assert(!(await shell("dumpsys activity activities | grep -F "+app+" || true")),'已有验收页面，保留现场');
  assert.equal(await local('test ! -e '+marker+' && echo new'),'new');
  console.log('桌面空闲 '+Math.floor(since/1000)+' 秒，无通话、锁屏或播放');
  if(preflight)return;
  const boundary=visible&&!rechecked?screenBoundaryDelay(power,since):0;
  if(boundary){
    console.log('内屏临近自动熄屏，等待后重新核对空闲状态');
    await delay(boundary);
    return idle({continueAt,rechecked:true});
  }
  if(!visible){
    assert.equal(process.env.VD_WAKE_AUTHORIZED,target,'未取得本次点亮内屏的单独许可');
    assert((await current()).includes(launcher));
    await shell('input keyevent KEYCODE_WAKEUP');
    console.log('已向内屏发送一次普通唤醒请求');
    await until(async()=>(await shell('dumpsys power | grep "Display Power:"')).includes('state=ON'),'内屏未点亮',5000);
    await delay(800);
    assert((await current()).includes(launcher),'唤醒后不在桌面，停止');
    assert(!(await shell('dumpsys window | grep isStatusBarKeyguard')).includes('isStatusBarKeyguard=true'),'唤醒后锁屏，停止');
  }
}
// SurfaceFlinger 的环形记录可能跨越重连。只看本轮截止线后的新时间戳，不重置设备全局统计。
function freshPresentations(lines,after=0){
  const values=lines.split('\n').slice(1).map(line=>Number(line.trim().split(/\s+/)[1]));
  return [...new Set(values.filter(n=>Number.isSafeInteger(n)&&n>after))].sort((a,b)=>a-b);
}
async function presentationTimes(after=0){
  const layers=await shell('dumpsys SurfaceFlinger --list | grep -F '+app+' | grep SurfaceView || true');
  const layer=layers.split('\n').find(line=>line.startsWith('SurfaceView')&&!line.includes('Background'));
  if(!layer||!/^[\w .#:\/$@()\[\]-]+$/.test(layer))return [];
  return freshPresentations(await shell("dumpsys SurfaceFlinger --latency '"+layer+"'"),after);
}
async function samples(after=0,observe){
  const times=await presentationTimes(after);
  if(times.length)observe?.(times.at(-1));
  if(times.length>3)console.log('SurfaceFlinger 呈现 '+times.length+' 帧，间隔 '+Math.round((times.at(-1)-times[0])/1e6)+' ms');
  return times.length;
}
async function run(continueAt=0,workflow=null,ink=null){
  await idle({continueAt});
  const pip=process.env.VD_PHONE_PIP===target;
  const stamp=process.env.VD_PHONE_STAMP===target;
  const tools=process.env.VD_PHONE_TOOLS===target;
  const mapping=process.env.VD_PHONE_MAPPING===target;
  const originalAudio=process.env.VD_PHONE_DIRECT_AUDIO===target;
  assert(!originalAudio||!pip&&!workflow&&!ink&&!tools&&!stamp);
  assert(!mapping||!pip&&!workflow&&!ink&&!tools&&!stamp);
  assert(!stamp||!pip&&!workflow&&!ink&&!tools);
  assert(!tools||!pip&&!workflow&&!ink);
  const lastInteraction=async()=>(await shell('dumpsys power |grep mLastUserActivityTime=')).match(/mLastUserActivityTime=(\d+)/)?.[1];
  const initialTouch=pip&&!emulator?await lastInteraction():null;
  if(workflow)assert(!pip&&workflow.port>=1024&&workflow.port<=65535&&/^[0-9a-f]{32}$/.test(workflow.challenge));
  const recovery=!!workflow&&process.env.VD_PHONE_RECOVERY===target;
  const typing=!!workflow&&process.env.VD_PHONE_INPUT===target;
  assert(!(recovery&&typing));
  if(ink)assert(!pip&&!workflow&&/^[0-9a-f]{32}$/.test(ink.challenge)&&/^[A-F0-9]{12}$/.test(ink.code));
  const flag=ink?' ink '+ink.challenge+' '+ink.code:workflow?(recovery?' recovery ':typing?' typing ':' workflow ')+workflow.port+' '+workflow.challenge:(pip?' pip':stamp?' stamp':tools?' tools':mapping?' mapping':'');
  const source=await fixture(recovery,false,typing,ink),name='tcp:'+source.port;
  const testMarker=source.port+flag+(originalAudio?' pcm':'');
  let forwarded=false,seeded=false,started=false,pid='';
  try{
    await adb('reverse','--no-rebind',name,name);forwarded=true;
    if(!emulator&&!(await shell('dumpsys power | grep "Display Power:"')).includes('state=ON'))await idle({continueAt});
    await local('set -C; mkdir -p files && echo '+testMarker+' > '+marker);
    seeded=true;
    if(!emulator)assert((await current()).includes(launcher));
    await shell('am start -W --display 0 -n '+activity);started=true;
    await delay(800);await ensureApp();
    pid=await shell('pidof '+app);assert(/^\d+$/.test(pid));
    const log=()=>adb('logcat','-d','--pid='+pid,'-s','VDIdle:I');
    console.log('独立验收版启动成功');
    const wait=async(pattern,timeout=23000)=>until(async()=>{
      const text=await log();
      if(!pip||!text.includes('steady ms='))await ensureApp();
      const error=text.match(/failed [a-z]+ \w+/);
      if(error){
        if(mapping)console.log('已完成映射阶段',Array.from(text.matchAll(/map (?:rejected [a-zA-Z]+|[a-z]+(?: [0-9]+)*)/g),m=>m[0]));
        if(tools)console.log('已完成浮钮阶段',Array.from(text.matchAll(/handle [a-z]+/g),m=>m[0]));
        if(ink)console.log('已完成批注阶段',Array.from(text.matchAll(/ink [a-z]+/g),m=>m[0]));
        if(workflow)console.log('已完成阶段',Array.from(text.matchAll(/workflow [a-z]+(?: [0-9x ]+)?/g),m=>m[0]));
        throw new Error(error[0]);
      }
      return pattern.exec(text);
    },'未取得应用内验收状态',timeout);
    const start=await wait(/video first=(\d+)/,recovery?98000:23000);
    if(recovery){
      const times=Array.from((await log()).matchAll(/workflow timeout (\d+)/g),found=>Number(found[1]));
      assert(times.length===2&&times[0]>=39500&&times[1]>=14500);
      assert.equal(trace.filter(m=>m[0]==='video.start').length,3);
      assert.equal(trace.filter(m=>m[0]==='session.authenticate').length,1);
      assert(trace.filter(m=>m[0]==='video.stop').length>=2);
      console.log('首次数据超时 '+times[0]+' ms，首次提交超时 '+times[1]+' ms，同连接恢复播放');
    }
    assert(trace.some(m=>m[0]==='session.authenticate')&&trace.some(m=>m[0]==='video.start'));
    console.log('本轮回环握手，开始播放至首个 MediaCodec 提交不超过 '+start[1]+' ms');
    await delay(6500);await ensureApp();await samples();
    const steady=await wait(/steady ms=(\d+) samples=(\d+) frames=(\d+) dropped=(\d+)/);
    console.log('播放头在 '+steady[1]+' ms 前进 '+steady[2]+' 个采样帧，视频已提交 '+steady[3]+' 帧，丢弃 '+steady[4]+' 帧');
    const strict=process.env.VD_PHONE_RENDER===target;
    if(strict||process.env.VD_PHONE_LAYER===target){
      const raw=await log(),found=raw.match(/render (\d+) (\d+) (\d+) (\d+) (\d+)/);
      assert(found,'未收到渲染回报诊断');
      const counters=raw.match(/callback counts (\d+) (\d+) (\d+) (\d+) (True|False)/);
      if(stamp)assert(counters&&counters[5]==='True');
      if(counters)console.log('渲染回调总数、结束标志、负时间、零时间及定时释放',counters.slice(1).join(' '));
      const [total,count,first,last,now]=found.slice(1).map(Number);
      assert(Number.isSafeInteger(now)&&now>2e9&&Number(steady[3])>=30);
      const valid=total>=count&&count>=3&&first>0&&last-first>=250000000&&last-first<=2e9&&last<=now;
      const [left,right]=valid?[first,last]:[now-2e9,now];
      const actual=(await presentationTimes()).filter(time=>time>=left&&time<=right);
      // 回报可延迟、批量送达或缺失。图层记录独立核对，不能用差值推算解码丢帧。
      console.log('渲染回报累计 '+total+'，首个回调有效性 '+(raw.match(/render callback (True|False)/)?.[1]||'未收到')+
        '，窗口 '+Math.round((right-left)/1e6)+' ms，回报 '+(valid?count+' 帧（'+((count-1)*1e9/(last-first)).toFixed(2)+' fps）':'未知')+
        '，同窗图层呈现 '+actual.length+' 帧');
      assert(actual.length>=4,'未取得同一时间窗的图层记录');
      if(strict)assert(valid,'严格校验未取得有效渲染回调');
    }
    if(pip){
      const frames=await wait(/pip frames=(\d+)/);
      assert(+frames[1]>0);
      console.log('小窗继续提交 '+frames[1]+' 帧，已屏蔽输入');
      // 系统进入画中画时可能短暂由小窗菜单或外接屏取得全局焦点。仅核对内屏并等待菜单自行收起。
      const onInner=async()=>{
        if(emulator)return current();
        const display=await shell('dumpsys window displays | grep -E "Display: mDisplayId=|mCurrentFocus="');
        return display.split('Display: mDisplayId=0')[1]?.split('Display: mDisplayId=')[0]||'';
      };
      const restored=await until(async()=>{
        const visible=await onInner();
        if(visible.includes(launcher)||visible.includes(app+'/'))return true;
        if(!visible.includes('=null')&&!visible.includes('com.android.systemui/')&&!visible.includes('PipMenu')){
          throw new Error('内屏出现其他应用，不切前台');
        }
      },'系统小窗未交还内屏焦点',10000);
      assert(restored);
      if(!emulator)assert(initialTouch&&initialTouch===await lastInteraction(),'验收过程中有新交互，停止');
      assert.equal(await shell('pidof '+app),pid);
      assert(!(await shell('dumpsys window | grep isStatusBarKeyguard')).includes('isStatusBarKeyguard=true'));
      await shell('am start -W --display 0 --activity-reorder-to-front --activity-single-top -n '+activity);
      await wait(/pip restored/);await ensureApp();
      assert.equal(trace.filter(m=>m[0]==='session.authenticate').length,1);
      assert.equal(trace.filter(m=>m[0]==='video.start').length,1);
      console.log('同一手机窗口和播放连接还原通过');
    }
    await wait(/passed/,workflow||ink||tools||mapping?85000:originalAudio?60000:23000);
    if(originalAudio){
      const audioLog=await log();
      const closed=Array.from(audioLog.matchAll(/pcm closed ([01])(?: route ([a-z]+))?[ \t]*\r?$/gm));
      assert.deepEqual(closed.map(match=>match[1]),['0','1']);
      const audioRows=Array.from(audioLog.matchAll(/pcm ([01]) (\d+) (\d+) (\d+) (\d+) (-?\d+) (-?\d+) (\d+)(?: route ([a-z]+))?[ \t]*\r?$/gm),
        row=>[...row.slice(1,9).map(Number),playbackOutput(row[9])]);
      assert.deepEqual(audioRows.map(row=>row[0]),[0,1]);
      for(const [mode,received,written,head,elapsed,tcp,silence,valid,output] of audioRows){
        console.log('静音回环取样输出',output??'未知','释放前输出',playbackOutput(closed[mode][2])??'未知');
        assert.equal(valid,140);
        if(tcp===-1)assert.equal(silence,-1);
        else{
          assert.equal(silence,mode?1936:1924);
          assert.equal(tcp,silence*valid);
        }
        console.log('音频 TCP 字节',tcp<0?'未知':tcp,'静音首包字节',silence<0?'未知':silence,'有效回调',valid);
        console.log('原协议音频本机回环',mode?'加密':'明文','接收',received,'实写',written,'播放头',head,'耗时 ms',elapsed);
        assert(received===140*1920&&written>0&&written<=received&&head>0&&head*4<=written&&elapsed>0);
      }
    }
    if(tools){
      const msg=await log(),found=msg.match(/handle rotated (\d+) (\d+)/);
      assert(found&&found[1]!==found[2]&&msg.includes('handle checked')&&msg.includes('handle network')&&msg.includes('handle guide'));
      console.log('默认网络回调注册、合成按量提示、临时免计费、旧网络丢失和迟到回调通过');
      const last=trace.findLastIndex(m=>m[1]==='MouseUp');
      assert(!trace.slice(last+1).some(m=>m[0]==='input.send'));
      assert.equal(trace.filter(m=>m[0]==='session.authenticate').length,1);
      console.log('浮钮拖动、吸边、取消、引导跳过与完成、显隐、失焦及旋转还原通过，可用宽度 '+found[1]+' → '+found[2]+' → '+found[1]);
    }
    if(ink){
      const report=await log(),late=report.match(/ink expiry (\d+)/);
      assert(report.includes('ink checked')&&late&&Number(late[1])<=700);
      console.log('对端五秒笔迹清除检查偏差 '+late[1]+' ms');
      const start=trace.findIndex(m=>m[0]==='annotation.join'),end=trace.findIndex(m=>m[0]==='annotation.leave');
      assert(start>0&&end>start);
      assert(!trace.slice(start,end).some(m=>m[0]==='input.send'));
      assert.deepEqual(trace.filter(m=>m[0].startsWith('annotation.')).map(m=>m[0]),
        ['annotation.join','annotation.stroke','annotation.stroke','annotation.clear','annotation.leave']);
      console.log('手机批注缩放、黑边、双向像素、清除、过期、输入隔离和退组通过');
    }
    if(workflow){
      const result=await log();
      const events=Array.from(result.matchAll(/workflow [a-z]+(?: [0-9x ]+)?/g),m=>m[0]);
      console.log('真机完成阶段',events);
      assert(events.includes('workflow files 1048576')&&events.includes('workflow display'));
      assert(events.includes('workflow entry')&&events.includes('workflow cleared'),'未确认设备页权限入口和断开回收');
      for(const stage of ['selection','received','multi','limits','space','expired','offline'])assert(events.includes('workflow '+stage));
      assert(events.some(row=>/^workflow retried [1-9]\d*$/.test(row.trim())));
      assert(events.some(row=>/^workflow verified [1-9]\d* [1-9]\d*$/.test(row.trim())),'未确认本轮文档校验和清理');
      const keys=trace.filter(m=>m[1]==='KeyDown'||m[1]==='KeyUp').map(m=>(m[1]==='KeyDown'?1:-1)*m[2]);
      console.log('回环组合键边沿',keys.join(' '));
      assert.deepEqual(keys.slice(0,6),[17,65,66,-65,-66,-17]);
      assert.deepEqual(keys.slice(6,8),[17,65]);
      assert.deepEqual(keys.slice(8,10).sort((a,b)=>a-b),[-65,-17]);
      if(events.includes('workflow macro')){
        assert.deepEqual(keys.slice(10,20),[68,-68,65,-65,68,-68,65,-65,70,-70]);
        if(typing){
          assert(events.includes('workflow typing'));
          const order=trace.filter(m=>m[1]==='TextInput').map(m=>m[3]);
          console.log('输入提交序号',order.join(' '));
          assert.deepEqual(order,[0,1,2,2,3,4]);
          assert.deepEqual(keys.slice(20,24),[8,-8,13,-13]);
          const repeat=keys.slice(24);
          assert(repeat.length>=3&&repeat.length<=24&&repeat.at(-1)===-9&&repeat.slice(0,-1).every(k=>k===9));
        }else assert.equal(keys.length,20);
      }else assert(!recovery&&keys.length===10);
      assert.equal(trace.filter(m=>m[0]==='session.authenticate').length,1);
    }
    const first=mapping?trace.findIndex(m=>m[1]==='KeyDown'&&m[2]===122):trace.length;
    if(mapping){
      const progress=await log();
      assert(first>0&&progress.includes('map checked')&&progress.includes('map library'));
      assert(progress.includes('map documents')&&progress.includes('map import')&&progress.includes('map menu')&&progress.includes('map edited'));
      assert(['picked','bindings','shared','aborted','mouse'].every(name=>progress.includes('map '+name)),'未完成真机组合或宏');
      const periods=progress.match(/map periods (\d+) (\d+) (\d+)/);
      assert(periods,'缺少设备内宏计时');
      const observed=periods.slice(1).map(Number);
      assert(observed.every((value,i)=>value>=[260,210,180][i]&&value<=[460,410,380][i]),'宏步骤提前或延误');
      console.log('菜单选键、清空、重复和错误拒绝通过，宏按住、暂停、按住的真机间隔 ms',observed.join(' '));
      console.log('独立文档回读、拒读、取消、破损与超限保护、来源搜索和管理弹窗通过');
      console.log('独立方案库迁移、编辑取消、保存重开、导入隔离与写失败保护通过');
      const frames=trace.filter(m=>m[0]==='input.touch');
      assert(frames.length>=8&&frames.every(row=>row[4]));
      const shape=frames.map(row=>[row[1],...row[5]]);
      const expanded=['frame',1,8192,32768,2,57343,32768];
      assert.deepEqual(shape.slice(0,3),[['start',1,16384,32768],['frame',1,16384,32768,2,49151,32768],expanded]);
      assert(shape.slice(3,-4).length>0);
      for(const beat of shape.slice(3,-4))assert.deepEqual(beat,expanded);
      assert.deepEqual(shape.slice(-4),[['frame',1,8192,32768],['end'],['start',1,32768,32768],['cancel']]);
      assert(!trace.slice(trace.indexOf(frames[0]),first).some(m=>m[0]==='input.send'));
      console.log('平板单指、双指、相向缩放、保持、依次抬起和取消通过，帧数',frames.length);
      const sent=trace.slice(first).filter(m=>m[0]==='input.send');
      const edges=sent.map(([,type,code,,x,y])=>{
        if(type==='MouseRelative')return 'move '+x+' '+y;
        if(type==='Scroll')return 'wheel '+y;
        const key=type==='KeyDown'||type==='KeyUp';
        assert(key||type==='MouseDown'||type==='MouseUp');
        return (key?'k':'m')+code+(type.endsWith('Down')?'+':'-');
      });
      console.log('手机控件回环边沿',edges.join(' '));
      assert.deepEqual(edges,[
        'k122+','k122-',
        // 三键由弹窗生成。二键和四键共用 Ctrl 和鼠标左键，双方都释放后才能抬起。
        'k67+','m4+','k117+','k117-','m4-','k67-',
        'k17+','m1+','k117+','k67+','k67-','k117-','m1-','k17-',
        // 宏完整运行一次，然后分别在按住和等待期间中断，后两次不应再产生中键。
        'k16+','k69+','k69-','k16-','m3+','m3-',
        'k16+','k69+','k69-','k16-','k16+','k69+','k69-','k16-',
        'k17+','m1+','m4+','m5+','m5-','m4-','m1-','k17-',
        'm3+','move 20 4','m3-','wheel 120','wheel -120','wheel 120','wheel -120',
        'wheel 120','wheel 120','wheel -120','wheel -120',
        'move 24 -12','move -18 4','m2+','m2-','k72+','k72-','k72+','k72-',
        'k74+','k74-','k75+','k75-','k84+','k84-',
        'k38+','k39+','k39-','k38-','k68+','k68-','k81+','k81-','k123+','k123-'
      ]);
      assert(progress.includes('map stick'));
      console.log('回环输入数',edges.length,'三键菜单、二键与四键重叠、宏中止和滚轮倍率通过');
      console.log('固定方向斜向、自由摇杆抢占、跨中线、右侧透传、重叠与缩放开关通过');
      console.log('映射键鼠四键、五键鼠标、双向滚轮、视角边界、双指右键、临时缩放、显隐锁定、功能夹与单击通过');
    }
    const edges=trace.slice(0,first).filter(m=>m[1]==='MouseDown'||m[1]==='MouseUp');
    assert.deepEqual(edges.map(m=>m[1]),['MouseDown','MouseUp','MouseDown','MouseUp','MouseDown','MouseUp']);
    assert(edges.every(m=>m[2]===1)&&trace.some(m=>m[1]==='MouseRelative'));
    assert(trace.some(m=>m[0]==='video.stop')&&trace.some(m=>m[0]==='input.release'));
    source.check();console.log('直接点击、相对拖动、虚拟鼠标、仅观看、停止和释放通过');
  }finally{
    try{
      if(started&&(!pid||await shell('pidof '+app+' || true')===pid))await shell('am force-stop '+app);
      if(seeded&&!(await shell('pidof '+app+' || true'))){
        await local('if test -f '+marker+' && grep -Fqx "'+testMarker+'" '+marker+'; then rm '+marker+'; fi');
      }
    }finally{
      await source.close();if(forwarded)await adb('reverse','--remove',name);
      await delay(450);
      console.log('测试端口已关闭，已回到原桌面 '+(await current()).includes(launcher));
    }
  }
}
module.exports={playbackOutput,idle,run,current,launcher,samples,presentationTimes,freshPresentations,screenBoundaryDelay};
if(require.main===module)run().catch(error=>{console.error(error.message.split('\n')[0].slice(0,160));process.exitCode=1;});
