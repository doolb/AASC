'use strict';
const assert=require('node:assert/strict');
const {spawn,execFile}=require('node:child_process');
const execute=require('node:util').promisify(execFile);
const {once}=require('node:events');
const {setTimeout:delay}=require('node:timers/promises');
const fs=require('node:fs/promises');
const path=require('node:path');
const {randomBytes,createHash}=require('node:crypto');
const {adb,shell,app,ensureApp,hierarchy,tap,seek,setInput,until,target}=require('./test-android-validation.cjs');

module.exports=async function testFiles({inbox,outbox,port,ticket,staging},hash){
  assert.equal(target,'emulator-5580');
  assert.equal((await adb('emu','avd','name')).split(/\r?\n/)[0],'VDValidation');
  assert.equal(await shell('getprop','ro.kernel.qemu'),'1');
  assert.match(await shell('pm','path',app),/base\.apk/);
  assert.match(await shell('wm','size'),/720x1280/);
  const local='/sdcard/Download/',name='tcp:'+port,started=performance.now();
  const suffix=randomBytes(6).toString('hex'),dir=path.dirname(outbox);
  const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
  const sample=(ext,incoming=ext)=>{
    const upload='up-'+suffix+'.'+ext,download='down-'+suffix+'.'+incoming;
    const file=path.join(dir,upload),remote=path.join(outbox,download);
    return {upload,download,file,remote,saved:path.join(dir,download)};
  };
  // 图像和短片都来自合成测试图。收件与发件的文件名分开，防止系统保存时改名或覆盖。
  const other=sample('txt','bin'),photo=sample('png'),movie=sample('mp4');
  await fs.writeFile(other.file,randomBytes(131081),{flag:'wx'});
  await fs.rename(path.join(outbox,'sample.bin'),other.remote);
  await execute('ffmpeg',['-nostdin','-v','error','-n','-f','lavfi','-i','testsrc2=size=320x180:rate=8',
    '-frames:v','1','-threads','1',photo.file,'-frames:v','12','-threads','1','-an','-c:v','mpeg4',movie.file],{timeout:30000});
  for(const item of [photo,movie])await fs.copyFile(item.file,item.remote,fs.constants.COPYFILE_EXCL);
  const samples=[other,photo,movie],cleanup=[];
  for(const item of samples){
    item.source=await fs.readFile(item.file);
    item.expected=await fs.readFile(item.remote);
  }
  assert.equal(digest(other.expected),hash);
  assert.equal(photo.source.toString('hex',0,8),'89504e470d0a1a0a');
  assert.equal(movie.source.toString('ascii',4,8),'ftyp');
  let forwarded=false,isolated=false;
  const privateCommand=cmd=>shell("run-as "+app+" sh -c 'cd files || exit 1; "+cmd+"'");
  const focus=()=>shell('dumpsys window windows | grep mCurrentFocus | tail -1');
  const inPicker=async()=>/com\.android\.documentsui\//.test(await focus());
  const picker=async()=>{
    await until(inPicker,'未进入 Android 文件选择器');
    await delay(600);
    const xml=await adb('exec-out','uiautomator','dump','/dev/tty');
    const nodes=[];
    for(const m of xml.matchAll(/<node\s+([^>]+)>/g)){
      const n=Object.fromEntries(Array.from(m[1].matchAll(/([a-z-]+)="([^"]*)"/g),x=>[x[1],x[2]]));
      if(n.package!=='com.android.documentsui')continue;
      const [l,t,r,b]=n.bounds.match(/\d+/g).map(Number);
      nodes.push({...n,x:Math.floor((l+r)/2),y:Math.floor((t+b)/2)});
    }
    return nodes;
  };
  const choose=async item=>{
    assert(item&&item.enabled==='true','文件选择器未出现本轮目标');
    assert(await inPicker());
    await shell('input','tap',String(item.x),String(item.y));await delay(850);
  };
  const openDownloads=async upload=>{
    let nodes=await picker();
    if(nodes.some(n=>n.text===upload))return nodes;
    const home=nodes.find(n=>/Show roots|Open navigation|显示根|打开导航/i.test(n['content-desc']));
    if(home){await choose(home);nodes=await picker();}
    const downloads=nodes.find(n=>/^(Downloads|下载)$/i.test(n.text));
    if(downloads){await choose(downloads);nodes=await picker();}
    return nodes;
  };
  try{
    await adb('reverse','--no-rebind',name,name);forwarded=true;
    await shell('am','force-stop',app);
    await shell('run-as',app,'mkdir','-p','files');
    await privateCommand('test ! -e files-device-backup || exit 1; test ! -e files-settings-backup || exit 1; if test -f devices.json; then mv devices.json files-device-backup; fi; if test -f ../shared_prefs/devices.xml; then mv ../shared_prefs/devices.xml files-settings-backup; fi');
    isolated=true;
    await shell('mkdir','-p',local);
    // 只有两个目标名都未使用，才将本轮文件加入清理清单。
    for(const {upload,download,file} of samples){
      await shell('test ! -e '+local+upload+' && test ! -e '+local+download);
      cleanup.push(local+upload,local+download);
      await adb('push',file,local+upload);
      await shell('am','broadcast','-a','android.intent.action.MEDIA_SCANNER_SCAN_FILE','-d','file://'+local+upload);
    }
    await shell('am','start','-W','-n',app+'/crc6476820796901764d1.UnifiedActivity');
    await delay(1800);await ensureApp();
    const fields=async()=>(await hierarchy()).filter(n=>n.class==='android.widget.EditText');
    await setInput((await fields())[0],'127.0.0.1');await setInput((await fields())[1],String(port));
    const form=await fields();
    assert.equal(form[0].text,'127.0.0.1');assert.equal(form[1].text,String(port));
    const secret=form.find(n=>n.password==='true');await tap(secret);await ensureApp();
    // 仅一次性测试凭证，避免出现在开发机命令行或诊断输出中。
    const writer=spawn('adb',['-s',target,'shell','-T','read value; input text "$value"'],{stdio:['pipe','ignore','ignore']});
    writer.stdin.end(ticket+'\n');assert.equal((await once(writer,'close'))[0],0);
    if((await shell('dumpsys input_method | grep mInputShown')).includes('mInputShown=true'))await shell('input','keyevent','4');
    await tap(await seek('连接音频与控制'));await tap(await seek('控制中心',-1,2));
    await tap(await seek('返回设备'));
    await tap(await seek('当前设备的文件'));
    console.log('模拟器已连接授权插件，已从当前设备进入文件页');
    await tap(await seek('选择文件发送'));
    await until(inPicker,'未进入系统文件选择器');await shell('input','keyevent','4');await delay(1000);
    assert((await hierarchy()).some(n=>n.text.includes('已取消授权')),'取消后未返回授权会话');
    assert.deepEqual(await fs.readdir(inbox),[],'取消后不应有收件');
    for(const {upload,source} of samples){
      await tap(await seek('选择文件发送'));
      let nodes=await openDownloads(upload);
      const rows=nodes.filter(n=>n.text===upload);
      assert.equal(rows.length,1,'系统选择器未显示唯一的本轮文件');
      await choose(rows[0]);
      if(await inPicker()){
        nodes=await picker();
        await choose(nodes.find(n=>/^(OPEN|SELECT|打开|选择)$/i.test(n.text)));
      }
      const received=path.join(inbox,upload);
      await until(async()=>await fs.stat(received).catch(()=>null),'上传结果不存在');
      const actual=await fs.readFile(received);
      assert.equal(digest(actual),digest(source));assert(actual.equals(source));
      console.log('系统选取上传通过',path.extname(upload),actual.length,'B');
    }
    assert.deepEqual((await fs.readdir(inbox)).sort(),samples.map(x=>x.upload).sort());
    await tap(await seek('刷新可下载文件'));await delay(800);
    // 下载列表按文件名排序，按屏幕顺序处理剩余项。上一次保存返回后重新查找，不能复用旧坐标。
    const pending=new Set(samples);
    while(pending.size){
      let entry,item;
      for(let step=0;step<5&&!entry;step++){
        const visible=await hierarchy();
        for(const candidate of pending){
          entry=visible.find(n=>n.text.startsWith('接收 '+candidate.download+' ·')&&n.class==='android.widget.Button'&&n.height>=48);
          if(entry){item=candidate;break;}
        }
        if(entry)break;
        await ensureApp();await shell('input','swipe','38','1000','38','700','520');await delay(800);
      }
      assert(entry&&item,'未找到本次可下载文档');await tap(entry);
      const {download,expected,saved}=item;
      const nodes=await openDownloads(item.upload);
      assert(nodes.some(n=>n.text===download),'系统文档名称与本轮文件不一致');
      await choose(nodes.find(n=>/^(SAVE|保存)$/i.test(n.text)));
      await until(async()=>Number(await shell('stat -c %s '+local+download+' 2>/dev/null || echo 0'))===expected.length,'下载文件未完整写入');
      await adb('pull',local+download,saved);
      const actual=await fs.readFile(saved);
      assert.equal(digest(actual),digest(expected));assert(actual.equals(expected));
      await ensureApp();pending.delete(item);
      console.log('系统新建保存通过',path.extname(download),actual.length,'B');
    }
    assert.deepEqual(await fs.readdir(staging),[]);
    await tap(await seek('清除已结束记录',1,10));await tap(await seek('断开插件连接'));
    console.log('系统文档取消、重新选择、传输、落盘、摘要、清记录和断开通过，耗时 ms',Math.round(performance.now()-started));
  }finally{
    if(isolated){
      await shell('am','force-stop',app);
      await privateCommand('if test -f files-device-backup; then mv -f files-device-backup devices.json; else rm -f devices.json; fi; if test -f files-settings-backup; then mv -f files-settings-backup ../shared_prefs/devices.xml; else rm -f ../shared_prefs/devices.xml; fi');
    }
    if(cleanup.length)await shell('rm','-f',...cleanup);
    if(forwarded)await adb('reverse','--remove',name);
  }
};
