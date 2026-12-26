'use strict';

// 仅使用开发机上命名为 VDValidation 的一次性模拟器和独立测试包，不接受网络 ADB 或实际手机。
const { promisify } = require('node:util');
const { execFile, spawn } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const { once } = require('node:events');
const assert = require('node:assert/strict');
const { WebSocketServer, WebSocket } = require('ws');
const run = promisify(execFile);
const target = process.argv[2] || 'emulator-5580';
const app = 'com.aasc.virtualdesktopclient.validation';
const adb = async (...args) => (await run('adb', ['-s', target, ...args], { timeout: 60000, maxBuffer: 1024 * 1024 })).stdout.trim();
const shell = async (...args) => adb('shell', ...args);
const trace = [];
async function until(test, description, ms = 18000) {
  const end = performance.now() + ms;
  do {
    const result = await test();
    if (result) return result;
    await delay(350);
  } while (performance.now() < end);
  throw new Error(description);
}
async function hierarchy() {
  // 仅解析本次验收活动的可见元素。不会输出输入框或 Android 其他应用的内容。
  const xml = await until(async () => {
    try {
      const value = await adb('exec-out', 'uiautomator', 'dump', '/dev/tty');
      if (value.includes('</hierarchy>')) return value;
    } catch { /* 窗口切换时 UIAutomation 暂不可用，待下一次稳定布局。 */ }
  }, '无法读取验收页控件',65000);
  const nodes = [];
  for (const match of xml.matchAll(/<node\s+([^>]+)>/g)) {
    const node = Object.fromEntries(Array.from(match[1].matchAll(/([a-z-]+)="([^"]*)"/g), x => [x[1], x[2]]));
    if (node.package !== app) continue;
    const [l,t,r,b] = node.bounds.match(/\d+/g).map(Number);
    nodes.push({ ...node, x: Math.floor((l+r)/2), y: Math.floor((t+b)/2), height: b-t });
  }
  return nodes;
}
async function ensureApp() {
  const focused = await shell('dumpsys window windows | grep mCurrentFocus | tail -1');
  assert(focused.includes(app + '/'), '验收应用不在前台，停止操作');
}
async function tap(item) {
  assert(item && item.enabled !== 'false', '测试控件不可用');
  await ensureApp();
  await shell('input', 'tap', String(item.x), String(item.y));
  await delay(380);
}
// 只在验收应用自己的滚动区域内滑动，横屏不向左侧视频注入触摸。
function scrollGesture(nodes,direction) {
  const panels=nodes.filter(n=>n.class==='android.widget.ScrollView' && n.scrollable==='true' && n.height>=100);
  const panel=panels.sort((a,b)=>b.height-a.height)[0];
  assert(panel,'未找到可安全滚动的验收区域');
  const [left,top,right,bottom]=panel.bounds.match(/\d+/g).map(Number);
  const inset=Math.floor((bottom-top)*0.2);
  const x=String(left+Math.min(14,Math.floor((right-left)/2)));
  const low=String(bottom-inset),high=String(top+inset);
  return ['input','swipe',x,direction>0?low:high,x,direction>0?high:low,'550'];
}
async function seek(text, direction=1, limit=8, match=null) {
  for (let i=0; i<=limit; i++) {
    const nodes = await hierarchy();
    const item=nodes.find((n,index)=>n.height>=32&&(match ? match(n,nodes[index-1]) :
      n.text===text || (n.class==='android.widget.Switch' && n.text.startsWith(text))));
    if(item)return item;
    if(i===limit)break;
    const gesture=scrollGesture(nodes,direction);
    await ensureApp();
    await shell(...gesture);
    await delay(650);
  }
  throw new Error('未找到控件 '+text);
}
// 旧版本中地址是第一个输入框。现在上方还有搜索框，必须核对字段语义。
async function deviceEndpoint(port) {
  const field=name=>seek(name,1,8,(node,previous)=>node.class==='android.widget.EditText'&&
    (node['content-desc']===name||previous?.text===name));
  await setInput(await field('宿主地址'),'127.0.0.1');
  assert.equal((await field('宿主地址')).text,'127.0.0.1');
  await setInput(await field('插件端口'),String(port));
  assert.equal((await field('插件端口')).text,String(port));
}
async function setTools(expanded) {
  const toggle=await until(async()=>(await hierarchy()).find(n=>n.class==='android.widget.Button'&&
    ['控制中心','收起控制中心'].includes(n['content-desc'])),'未找到会话侧栏开关');
  if((toggle['content-desc']==='收起控制中心')!==expanded)await tap(toggle);
}
async function setInput(item, value) {
  assert(item && item.class === 'android.widget.EditText' && item.password !== 'true');
  assert(/^[0-9.]+$/.test(value));
  await tap(item);
  await shell('input keyevent 123 ' + '67 '.repeat(20) + ' ; input text ' + value);
  if ((await shell('dumpsys input_method | grep mInputShown')).includes('mInputShown=true')) await shell('input','keyevent','4');
  await delay(440);
}
async function fixture(startup=false,web=false,typing=false,ink=null) {
  // 生成循环测试图与双声道正弦信号，数据只在内存中传递，不读取宿主屏幕、麦克风或剪贴板。
  const server = new WebSocketServer({host:'127.0.0.1',port:0,path:'/session',maxPayload:65536});
  await once(server,'listening');
  const port = server.address().port;
  let encoder, timer, phase=0, failure,attempts=0;
  const stop = () => { clearInterval(timer);encoder?.kill();encoder=null;timer=null; };
  server.on('connection', ws => {
    const send = data => { if(ws.readyState===WebSocket.OPEN)ws.send(data); };
    const reply = (type,extra={}) => send(JSON.stringify({type,...extra}));
    const audio = () => {
      if (timer) return;
      timer=setInterval(()=>{
        if(ws.bufferedAmount>4*1024*1024)return;
        const data=Buffer.alloc(1+960*4);data[0]=1;
        for(let i=0;i<960;i++){
          const tone=Math.trunc(Math.sin(2*Math.PI*440*phase++/48000)*128);
          data.writeInt16LE(tone,1+i*4);data.writeInt16LE(tone,3+i*4);
        }
        send(data);
      },20);
    };
    ws.on('message',bytes=>{
      const message=JSON.parse(bytes.toString());
      // 合成输入只保留期望文本的编号。非预期内容也不输出原文。
      const textId=typing&&message.kind==='TextInput'?['中文','测试','重','输入','恢复'].indexOf(message.data):null;
      // 只有专用映射回环记录合成的相对位移与滚动数值，其他场景仍不记录坐标。
      const motion=process.env.VD_PHONE_MAPPING===target&&['MouseRelative','Scroll'].includes(message.kind);
      // 只在专用合成触点场景核对完整帧。其他模式不获取触点或坐标。
      const tablet=process.env.VD_PHONE_MAPPING===target&&message.type==='input.touch';
      const detail=tablet?[message.tabletStream==='a'.repeat(32),message.contacts]:motion?[message.x,message.y]:[];
      trace.push([message.type,message.kind,message.code,textId,...detail]);
      if(ink&&ink.receive(ws,message,send,reply))return;
      switch(message.type){
        case 'session.authenticate':reply('session.ready',{protocol:2,audio:true,video:true,input:true,textInput:typing});break;
        case 'session.ping':reply('session.pong',{id:message.id});break;
        case 'audio.start':audio();reply('audio.ready',{sampleRate:48000,channels:2,bitsPerSample:16});break;
        case 'audio.stop':clearInterval(timer);timer=null;break;
        case 'video.stop':stop();break;
        case 'video.start':{
          stop();audio();reply('video.pending',{id:message.id});
          if(startup&&++attempts<=2){
            // 第一轮只有音频，第二轮仅收到一个未形成完整 MP4 box 的头部。两轮都不得误报出画。
            if(attempts===2)send(Buffer.from([2,0,0,0,24]));
            break;
          }
          if(web)reply('video.format',{data:'video/mp4; codecs="avc1.42C01E"'});
          const stream=encoder=spawn('ffmpeg',['-nostdin','-v','error','-re','-f','lavfi','-i','testsrc2=size=640x360:rate=24','-an',
            '-c:v','libx264','-threads','2','-preset','ultrafast','-tune','zerolatency','-bf','0','-g','24',
            '-movflags','+frag_keyframe+empty_moov+default_base_moof','-frag_duration','80000','-f','mp4','pipe:1'],{stdio:['ignore','pipe','inherit']});
          stream.on('error',e=>{failure=e;});
          stream.stdout.on('data',part=>{if(encoder===stream)send(Buffer.concat([Buffer.from([2]),part]));});
          const canTouch=process.env.VD_PHONE_MAPPING===target;
          reply('video.ready',{id:message.id,...(canTouch?{tabletTouch:true,tabletStream:'a'.repeat(32)}:{})});
          // 另一操作失败不能中止当前媒体。
          reply('operation.error',{id:'other',error:'not_supported'});
          break;
        }
      }
    });
    ws.on('close',stop);
  });
  return {port,check:()=>{if(failure)throw failure;},close:async()=>{
    stop();for(const ws of server.clients)ws.terminate();await new Promise(resolve=>server.close(resolve));
  }};
}
async function test() {
  assert(/^emulator-\d+$/.test(target));
  assert.equal((await adb('emu','avd','name')).split(/\r?\n/)[0],'VDValidation');
  assert.equal(await shell('getprop','ro.kernel.qemu'),'1');
  assert.match(await shell('pm','path',app),/base\.apk/);
  assert.match(await shell('wm','size'),/720x1280/);
  const startup=process.env.VD_VIDEO_STARTUP==='1';
  const source=await fixture(startup);
  const name='tcp:'+source.port;
  // 仅在一次性验收包的私有目录内隔离本轮映射，重复运行不会堆叠控件。
  const privateCommand=cmd=>shell("run-as "+app+" sh -c 'cd files || exit 1; "+cmd+"'");
  const tools=process.env.VD_SESSION_TOOLS==='1';
  const preference='../shared_prefs/vd-session-tools.xml';
  let forwarded=false,isolated=false,protectedSettings=false,protectedDevices=false;
  const saved="mapping-library.json.validation-backup";
  try {
    await adb('reverse','--no-rebind',name,name);forwarded=true;
    await shell('am','force-stop',app);
    await shell('run-as',app,'mkdir','-p','files');
    await privateCommand("test ! -e "+saved+" || exit 1; if test -f mapping-library.json; then mv mapping-library.json "+saved+"; fi");
    isolated=true;
    await privateCommand('test ! -e devices.validation || exit 1; if test -f devices.json; then mv devices.json devices.validation; fi');
    protectedDevices=true;
    if(tools){
      await privateCommand("test ! -e "+preference+".validation || exit 1; if test -f "+preference+"; then mv "+preference+" "+preference+".validation; fi");
      protectedSettings=true;
    }
    await shell('am','start','-W' ,'-n',app+'/crc6476820796901764d1.UnifiedActivity');
    await delay(650);
    await deviceEndpoint(source.port);
    await tap(await seek('连接音频与控制'));
    await until(()=>trace.some(m=>m[0]==='session.authenticate'),'没有连接本次模拟服务');
    await tap(await seek('开始插件视频',-1));
    await until(()=>trace.some(m=>m[0]==='video.start'),'没有视频请求');
    if(startup){
      for(const [index,label] of ['未收到视频数据','未输出首帧'].entries()){
        await until(()=>trace.filter(m=>m[0]==='video.stop').length===index+1,'未停止超时媒体',index===0?60000:32000);
        await until(async()=>(await hierarchy()).some(n=>n.text?.includes(label)),'未显示阶段错误 '+label);
        assert.equal(trace.filter(m=>m[0]==='session.authenticate').length,1);
        console.log('模拟器超时状态通过 '+label);
        await tap(await seek('开始插件视频',-1));
        await until(()=>trace.filter(m=>m[0]==='video.start').length===index+2,'同连接未能重试');
      }
    }
    const pid=await shell('pidof',app);
    const log=async()=>adb('logcat','-d','--pid='+pid,'-s','VDPluginVideo:I','VDValidation:I');
    await until(async()=>/已提交 \d+ 帧/.test(await log()),'未收到测试图的解码提交');
    console.log('已连接，收到模拟视频');
    if(tools){
      const first=await seek('引导',1,1);
      const begin=trace.length;
      await ensureApp();
      await shell('input','swipe',String(first.x),String(first.y),'95',String(first.y+65),'700');
      const last=await seek('引导',1,1);
      assert(last.x<first.x-200,'浮动入口未吸附左侧');
      await tap(last);await tap(await seek('跳过'));
      await seek('☰',1,1);
      assert(!trace.slice(begin).some(m=>m[0]==='input.send'),'拖动引导浮钮穿透到视频');
      console.log('浮动入口拖动、吸边、跳过及输入隔离通过');
    }
    await setTools(true);
    // 模拟器合成器负载高时布局可能在滚动结束后变动。重新定位并读回开关，不盲目执行第二次反转。
    for (let attempt=0;attempt<3;attempt++) {
      const toggle=await seek('播放系统声音');
      if(toggle.checked==='true')break;
      await tap(toggle);
    }
    assert.equal((await seek('播放系统声音')).checked,'true','系统声音开关未开启');
    await until(async()=>/plugin-pcm-first=[1-9]/.test(await log()),'未确认模拟 PCM 写入');
    assert(!trace.some(m=>m[0]==='audio.start'),'已有视频时重复发起单音频会话');
    console.log('系统音频测试通过');
    if(tools){
      const frames=async()=>Number(Array.from((await log()).matchAll(/已提交 (\d+) 帧/g),m=>Number(m[1])).at(-1)||0);
      const beforeRotate=await frames();
      await tap(await seek('本次方向 · 跟随系统'));await tap(await seek('横屏'));
      await delay(1300);
      const landscape=await hierarchy();
      assert(landscape.some(n=>n.x>720||Number(n.bounds.match(/\d+/g)[2])>720),'没有切换横屏');
      await tap(await seek('本次方向 · 横屏',1,10));await tap(await seek('竖屏'));
      await delay(1200);assert((await hierarchy()).some(n=>n.y>720),'没有切换竖屏');
      assert.equal(await shell('pidof',app),pid);
      assert.equal(trace.filter(m=>m[0]==='session.authenticate').length,1,'旋转重建了连接');
      assert(!trace.some(m=>m[0]==='video.stop'),'旋转停止了解码');
      await until(async()=>(await frames())>beforeRotate,'旋转后画面未继续提交');
      console.log('横竖屏切换及解码继续通过');
    }
    const watch='仅观看（停用键鼠、文字和手柄）';
    // 横竖屏切换后滚动的最后一段惯性可能在控件定位后才结束，必须读回再决定是否切换。
    const setWatch=async expected=>{
      for(let attempt=0;attempt<3;attempt++) {
        const toggle=await seek(watch,-1);
        if(toggle.checked===expected)return;
        await tap(toggle);
      }
      assert.equal((await seek(watch,-1)).checked,expected,'仅观看开关未达到目标状态');
    };
    await setWatch('true');
    const before=trace.length;
    await ensureApp();await shell('input','keyevent','KEYCODE_B');await delay(200);
    assert(!trace.slice(before).some(m=>m[0]==='input.send'),'仅观看期间发出了实体键');
    await setWatch('false');
    await tap(await seek('键盘 / 鼠标',-1));
    await tap(await seek('启用按键映射'));
    await tap(await seek('编辑按键映射'));
    await tap(await seek('添加单键 / 组合键'));
    const nameField=(await hierarchy()).find(n=>n.class==='android.widget.EditText');
    await tap(nameField);
    await shell('input','text','A');
    if((await shell('dumpsys input_method | grep mInputShown')).includes('mInputShown=true'))await shell('input','keyevent','4');
    await tap(await seek('添加'));await tap(await seek('保存映射并启用'));
    await setTools(false);
    const screen=await hierarchy();
    assert(!screen.some(n=>n.text==='键盘 / 鼠标'),'未收起控制中心');
    console.log('映射保存完成');const video=screen.find(n=>n.class.endsWith('SurfaceView')||n.class.endsWith('KeyMappingView'));
    await tap(video||{x:360,y:487});
    await until(()=>trace.some(m=>m[1]==='KeyUp'&&m[2]===65),'映射按键未释放');
    assert.deepEqual(trace.filter(m=>m[1]==='KeyDown'||m[1]==='KeyUp').map(m=>m.slice(1)),[['KeyDown',65],['KeyUp',65]]);
    assert(!trace.some(m=>m[1]==='MouseDown'),'映射穿透到视频');
    const offset=trace.length;
    await setTools(true);
    await tap(await seek('电脑键盘 · 组合与快捷键',1,12));
    await tap(await seek('复制'));
    await until(()=>trace.slice(offset).some(m=>m[1]==='KeyUp'&&m[2]===17),'未收到电脑快捷组合');
    assert.deepEqual(trace.slice(offset).filter(m=>m[1]==='KeyDown'||m[1]==='KeyUp').map(m=>m.slice(1)),
      [['KeyDown',17],['KeyDown',67],['KeyUp',67],['KeyUp',17]]);
    await tap(await seek('收起'));
    await setTools(true);
    console.log('仅观看与电脑快捷键逆序释放通过');
    const frames=Array.from((await log()).matchAll(/已提交 (\d+) 帧/g),m=>Number(m[1])).at(-1);
    assert(frames>=30,'视频未持续提交');
    await tap(await seek('停止插件视频',-1,14));
    await until(()=>trace.some(m=>m[0]==='video.stop'),'停止媒体未回收');
    await tap(await seek('断开插件连接'));
    await until(async()=>(await hierarchy()).some(n=>n.text==='已断开'),'退出状态未更新');
    assert(trace.some(m=>m[0]==='input.release'));
    const remembered=JSON.parse(await privateCommand('cat devices.json'));
    assert.equal(remembered.Items.length,1);
    assert.equal(remembered.Items[0].Address,'127.0.0.1');
    assert.equal(remembered.Items[0].Port,source.port);
    assert(!/token|account|password/i.test(JSON.stringify(remembered)));
    source.check();
    console.log('模拟器插件视频、音频、操作隔离、映射按下与释放、断开通过，已提交至少 '+frames+' 帧');
  }finally{
    try {
      await shell('am','force-stop',app);
      if(protectedDevices)await privateCommand('if test -f devices.validation; then mv -f devices.validation devices.json; else rm -f devices.json; fi');
      if(protectedSettings)await privateCommand("if test -f "+preference+".validation; then mv -f "+preference+".validation "+preference+"; else rm -f "+preference+"; fi");
      if(isolated)await privateCommand("if test -f "+saved+"; then mv -f "+saved+" mapping-library.json; else rm -f mapping-library.json; fi");
    } finally {
      await source.close();
      if(forwarded)await adb('reverse','--remove',name);
    }
  }
}
module.exports={adb,shell,app,ensureApp,hierarchy,tap,seek,setInput,until,target,fixture,trace,deviceEndpoint,setTools,scrollGesture};
if(require.main===module)test().catch(error=>{console.error(error.message);process.exitCode=1;});
