'use strict';
const {spawn,execFileSync}=require('node:child_process');
const {randomBytes}=require('node:crypto');
const fs=require('node:fs/promises');
const path=require('node:path');
const {setTimeout:delay}=require('node:timers/promises');
const {once}=require('node:events');
const assert=require('node:assert/strict');
const puppeteer=require('puppeteer');
const {launch}=require('./test-files.cjs');

// 仅在一次性网络命名空间内为 Linux 的托管 HttpListener 适配升级请求。
// 不监听回环或通配地址，媒体套接字直接连接。握手之外的字节只做流转发。
async function relayUpgrade(port){
  const net=require('node:net'),clients=new Set();
  const listener=net.createServer(socket=>{
    let pending=Buffer.alloc(0),upstream;
    clients.add(socket);
    const close=()=>{socket.destroy();upstream?.destroy();clients.delete(socket);};
    socket.on('error',close).on('close',close).setTimeout(5000,close);
    function header(part){
      pending=Buffer.concat([pending,part]);
      const end=pending.indexOf('\r\n\r\n');
      if(pending.length>8192)return close();
      if(end<0)return;
      const lines=pending.subarray(0,end).toString('latin1').split('\r\n');
      const expected='host: [fd42:254:8::2]:'+port;
      const slots=lines.filter(line=>/^host:/i.test(line));
      if(lines[0]!=='GET /session HTTP/1.1'||slots.length!==1||slots[0].toLowerCase()!==expected||
          !lines.some(line=>/^upgrade: websocket$/i.test(line)))return close();
      lines[lines.indexOf(slots[0])]='Host: 10.254.8.2:'+port;
      socket.pause();socket.off('data',header);
      upstream=net.connect({host:'10.254.8.2',port,localAddress:'10.254.8.2'},()=>{
        socket.setTimeout(0);
        upstream.write(lines.join('\r\n')+'\r\n\r\n','latin1');
        upstream.write(pending.subarray(end+4));pending=null;
        upstream.pipe(socket);socket.pipe(upstream);
      });
      upstream.on('error',close).on('close',close);
    }
    socket.on('data',header);
  });
  listener.listen({host:'fd42:254:8::2',port,ipv6Only:true});await once(listener,'listening');
  return ()=>{listener.close();for(const socket of clients)socket.destroy();};
}

module.exports=async function run({temp,host}){
  assert.equal(process.pid,1);
  const ipv6=process.env.VD_MEDIA_IPV6==='1',address=ipv6?'[fd42:254:8::2]':'10.254.8.2';
  const tablet=process.env.VD_MEDIA_TABLET==='1';
  const secret=randomBytes(32).toString('hex');
  const config=path.join(temp,'turn.conf');
  await fs.writeFile(config,[
    'listening-ip=10.254.8.1','relay-ip=10.254.8.1','listening-port=3479',
    'min-port=52000','max-port=52100','realm=media.invalid','fingerprint','use-auth-secret',
    'static-auth-secret='+secret,'no-cli','no-tls','no-dtls','no-tcp-relay','total-quota=16','user-quota=2',
    'verbose','relay-threads=1','no-software-attribute','no-auth-pings','no-multicast-peers',
    'pidfile='+path.join(temp,'turn.pid'),'userdb='+path.join(temp,'turn.db'),'log-file=stdout'
  ].join('\n')+'\n',{mode:0o600});
  const turn=spawn(process.env.AASC_TURNSERVER||'turnserver',['-c',config],{stdio:['ignore','pipe','ignore']});
  let allocations=0;
  turn.stdout.on('data',part=>{allocations+=(String(part).match(/ALLOCATE processed, success/ig)||[]).length;});
  await once(turn,'spawn');await delay(650);
  assert.equal(turn.exitCode,null,'临时 TURN 启动失败');
  let server,browser,page,stopRelay;
  try{
    const frame=execFileSync('ffmpeg',['-hide_banner','-loglevel','error','-f','lavfi','-i','testsrc2=size=320x180:rate=25',
      '-vframes','1','-vcodec','libx264','-threads','1','-pix_fmt','yuv420p','-profile:v','baseline','-preset','ultrafast',
      '-tune','zerolatency','-x264-params','keyint=1','-f','h264','pipe:1']).toString('base64');
    server=launch('dotnet',['tests/HostTests/bin/Release/net10.0/HostTests.dll','--rtc-fixture'],host,'VD_RTC_FIXTURE ');
    server.child.stdin.write(JSON.stringify({secret,frame,ipv6,tablet})+'\n');
    const {token,port}=JSON.parse(await server.info);
    if(ipv6)stopRelay=await relayUpgrade(port);
    console.log('临时媒体宿主和授权中转就绪');
    const nativeQuality=process.env.VD_MEDIA_HEALTH==='1'&&process.env.VD_MEDIA_CLIENT==='native';
    const checkNative=async(blocked=false)=>{
      const native=launch('dotnet',['tests/MediaRouteSmoke/bin/Release/net10.0/MediaRouteSmoke.dll'],
        path.resolve(__dirname,'..'),'VD_RTC_NATIVE ');
      const input=JSON.stringify({token,port,blocked,ipv6,quality:nativeQuality,tablet})+'\n';
      if(!nativeQuality)native.child.stdin.end(input);
      const [result]=await Promise.all([native.info,nativeQuality&&
        require('./test-media-impairment.cjs').native(native.child,nft,input)]);
      const rows=JSON.parse(result);
      assert.equal(await native.finished,0);
      assert.deepEqual(rows.map(row=>row.mode),ipv6||nativeQuality||tablet?['direct']:blocked?['auto']:['direct','udp','tcp','direct']);
      console.log('WPF 媒体接收与 PCM 解码通过 '+JSON.stringify(rows));
    };
    const nft=(...args)=>execFileSync('nft',args,{encoding:'utf8'});
    const dropUdp=()=>{
      nft('add','table','inet','vd_media_lab');
      nft('add','chain','inet','vd_media_lab','out','{ type filter hook output priority -10; policy accept; }');
      nft('add','rule','inet','vd_media_lab','out','udp sport 52000-52100 udp dport 52000-52100 accept');
      nft('add','rule','inet','vd_media_lab','out','meta l4proto udp counter drop');
    };
    if(process.env.VD_MEDIA_CLIENT!=='web'){
      await checkNative();
      if(nativeQuality)return;
      if(!ipv6&&!tablet){
      dropUdp();await checkNative(true);
      assert.match(nft('list','chain','inet','vd_media_lab','out'),/packets [1-9][0-9]* bytes/);
      nft('delete','table','inet','vd_media_lab');
      await delay(10300);
      }
      if(process.env.VD_MEDIA_CLIENT==='native')return;
    }
    browser=await puppeteer.launch({headless:true,executablePath:process.env.VD_TEST_CHROMIUM||undefined,
      args:['--no-sandbox','--disable-dev-shm-usage','--no-proxy-server','--autoplay-policy=no-user-gesture-required',
        '--disable-features=WebRtcHideLocalIpsWithMdns','--disable-background-networking']});
    page=await browser.newPage();page.setDefaultTimeout(30000);
    const errors=[];
    page.on('pageerror',error=>errors.push(error.name));
    page.on('dialog',async dialog=>{await dialog.accept();});
    await page.evaluateOnNewDocument(()=>{
      // 仅保留状态、帧、路由类型和计数，绝不输出信令、原始候选、地址与凭据。
      window.testRoute={peers:[],trace:[],displayed:0,attempts:[],received:[],first:0,rates:[]};
      const Peer=window.RTCPeerConnection;
      window.RTCPeerConnection=class extends Peer{
        constructor(settings){
          super(settings);
          window.testRoute.peers.push(this);
          window.testRoute.attempts.push(settings.iceTransportPolicy==='relay'?
            settings.iceServers[0].urls.split('=').at(-1):'direct');
          this.addEventListener('connectionstatechange',()=>window.testRoute.trace.push(this.connectionState));
        }
      };
      const Socket=window.WebSocket;
      window.WebSocket=class extends Socket{
        constructor(url){
          super(url);
          this.addEventListener('message',event=>{
            if(typeof event.data!=='string')return;
            const m=JSON.parse(event.data);
            if(m.type==='rtc.stats'){
              const rate=JSON.parse(m.data).videoBitrate;
              if(Number.isSafeInteger(rate))window.testRoute.rates.push(rate);
            }
            if(m.type==='session.ready')window.testRoute.received.push([m.type,m.webrtc,m.mediaTurn,m.mediaTurnTcp]);
            if(['operation.error','session.error','rtc.error','rtc.turn.ready','rtc.answer','video.ready'].includes(m.type))
              window.testRoute.received.push([m.type,/^[a-z_]+$/.test(m.error||'')?m.error:null]);
          });
        }
      };
      document.addEventListener('DOMContentLoaded',()=>{
        const video=document.getElementById('video');
        const display=()=>{
          const ctx=window.testRoute;
          if(ctx.peers.length>ctx.base&&ctx.peers.at(-1)?.connectionState==='connected'){
            ctx.displayed++;
            if(!ctx.first)ctx.first=performance.now();
          }
          video.requestVideoFrameCallback(display);
        };
        video.requestVideoFrameCallback(display);
      });
    });
    await page.goto('http://10.254.8.2:'+port+'/');
    const click=id=>page.evaluate(id=>document.getElementById(id).click(),id);
    const connect=async()=>{
      await page.evaluate((port,token,address)=>{
        for(const [id,value] of Object.entries({address,port,token})){
          const field=document.getElementById(id);field.value=value;field.dispatchEvent(new Event('input',{bubbles:true}));
        }
        document.getElementById('connect').click();
      },port,token,address);
      await page.waitForFunction(()=>!document.getElementById('mediaRoute').hidden&&!document.getElementById('videoStart').disabled,{timeout:9000});
      assert.equal(await page.$eval('#mediaRouteChoice',n=>n.value),'direct');
    };
    await connect();
    const select=async choice=>page.$eval('#mediaRouteChoice',(node,value)=>{
      node.value=value;node.dispatchEvent(new Event('change'));
    },choice);
    const play=async(choice,reconnect=false,expected=choice)=>{
      await select(choice);
      const before=await page.evaluate(()=>{
        const ctx=window.testRoute;ctx.first=0;ctx.base=ctx.peers.length;
        return {count:ctx.peers.length,displayed:ctx.displayed,start:performance.now()};
      });
      await click(reconnect?'mediaRouteApply':'videoStart');
      await page.waitForFunction(b=>{
        const ctx=window.testRoute;
        return ctx.peers.length>b.count&&ctx.peers.at(-1).connectionState==='connected'&&ctx.displayed>=b.displayed+24&&
          document.getElementById('transportStatus').textContent.includes(' · ');
      },{timeout:47000},before);
      const report=await page.evaluate(async before=>{
        const ctx=window.testRoute,peer=ctx.peers.at(-1),stats=await peer.getStats(),values=Array.from(stats.values());
        const transport=values.find(s=>s.type==='transport'&&s.selectedCandidatePairId);
        const pair=stats.get(transport?.selectedCandidatePairId),local=stats.get(pair?.localCandidateId),remote=stats.get(pair?.remoteCandidateId);
        const inbound=kind=>values.find(s=>s.type==='inbound-rtp'&&s.kind===kind);
        const sound=inbound('audio'),video=inbound('video');
        return {mode:ctx.attempts.at(-1),ipv6:remote?.address?.includes(':'),local:local?.candidateType,remote:remote?.candidateType,protocol:local?.relayProtocol,
          firstMs:Math.round(ctx.first-before.start),displayed:ctx.displayed-before.displayed,decoded:video?.framesDecoded,
          pcm:sound?.totalSamplesReceived,audioBytes:sound?.bytesReceived,videoBytes:video?.bytesReceived,
          lost:video?.packetsLost,previousClosed:ctx.peers.slice(0,-1).every(p=>p.signalingState==='closed'),
          route:document.getElementById('transportStatus').textContent};
      },before);
      console.log(JSON.stringify(report));
      assert(report.pcm>0&&report.audioBytes>0&&report.decoded>=24&&report.videoBytes>0&&report.previousClosed);
      assert.equal(report.mode,expected);
      if(ipv6)assert.equal(report.ipv6,true);
      assert(report.route.includes(ipv6?'IPv6':'IPv4'),"界面未显示实际选中的地址族");
      if(expected==='direct')assert(report.local!=='relay'&&report.remote!=='relay'&&report.route.includes('直达'));
      else assert(report.local==='relay'&&report.remote==='relay'&&report.route.includes('TURN')&&report.protocol===expected);
    };
    await play('direct');
    if(tablet){
      await require('./test-media-tablet.cjs')(page);
      await click('videoStop');await click('disconnect');
      assert.deepEqual(errors,[]);
      server.child.stdin.end('verify\n');
      assert.equal(await server.finished,0);
      console.log('共享原生端和 Chromium 双指缩放、正常抬起与取消通过宿主替身核验');
      return;
    }
    if(process.env.VD_MEDIA_HEALTH==='1'){
      assert(!ipv6&&process.pid===1);
      await require('./test-media-impairment.cjs')(page,nft);
      await click('videoStop');await click('disconnect');assert.deepEqual(errors,[]);
      assert(await page.$eval('#rtcMetrics',node=>node.hidden));
      return;
    }
    if(!ipv6)await require('./test-picture-window.cjs')(page);
    if(ipv6){
      await click('videoStop');await click('disconnect');assert.deepEqual(errors,[]);
      console.log('浏览器经 IPv6 信令适配，直接 IPv6 媒体路径与帧回调通过');return;
    }
    const change=Date.now();
    await play('udp',true);
    if(Date.now()-change<9500){
      await select('tcp');await click('mediaRouteApply');
      assert((await page.$eval('#mediaRouteNote',e=>e.textContent)).includes('间隔'));
    }
    await delay(Math.max(0,change+10300-Date.now()));
    await play('tcp',true);
    await delay(10200);await play('direct',true);
    await click('videoStop');await click('disconnect');await page.waitForFunction(()=>!document.getElementById('connect').disabled);
    await connect();
    // 只在新建的进程、网络命名空间中丢弃两端 UDP。coturn 内部两分配之间仍能转发数据。
    dropUdp();
    await select('auto');await click('videoStart');
    await page.waitForFunction(()=>window.testRoute.received.filter(row=>row[0]==='rtc.answer').length>=5);
    await click('videoStop');
    const stopped=await page.evaluate(()=>window.testRoute.peers.length);
    await delay(9100);
    assert(await page.evaluate(count=>window.testRoute.peers.length===count&&
      window.testRoute.peers.every(p=>p.signalingState==='closed'),stopped));
    await play('auto',false,'tcp');
    assert.deepEqual(await page.evaluate(()=>window.testRoute.attempts.slice(-3)),['direct','udp','tcp']);
    assert.match(nft('list','chain','inet','vd_media_lab','out'),/packets [1-9][0-9]* bytes/);
    console.log('取消没有触发重试。阻断 UDP 时已从直达经 UDP 尝试切至授权 TCP');
    // 同一已认证会话恢复 UDP 后，从实际 TCP 中转切回直达。先保留媒体，确认切换才释放旧连接。
    const readyCount=()=>page.evaluate(()=>window.testRoute.received.filter(row=>row[0]==='session.ready').length);
    const authenticated=await readyCount();
    nft('delete','table','inet','vd_media_lab');
    assert(await page.evaluate(()=>window.testRoute.peers.at(-1).connectionState==='connected'));
    await play('direct',true);
    assert.equal(await readyCount(),authenticated);
    assert.deepEqual(await page.evaluate(()=>window.testRoute.attempts.slice(-4)),['direct','udp','tcp','direct']);
    await click('videoStop');
    await page.waitForFunction(()=>window.testRoute.peers.every(p=>p.signalingState==='closed'));
    await click('disconnect');
    console.log('UDP 恢复后同一认证连接从 TCP 中转切回直达，音画、旧会话回收与停止通过');
    assert.deepEqual(errors,[]);console.log('浏览器视频直达、UDP、TCP 中转、恢复直达及重连重置通过，观测到的分配次数 '+allocations);
  }catch(error){
    if(page)console.log(await page.evaluate(()=>({
      trace:window.testRoute?.trace,attempts:window.testRoute?.attempts,received:window.testRoute?.received,
      displayed:window.testRoute?.displayed,route:document.getElementById('transportStatus')?.textContent,
      note:document.getElementById('mediaRouteNote')?.textContent,status:document.getElementById('status')?.textContent,
      disabled:document.getElementById('videoStart')?.disabled
    })).catch(()=>null));
    throw error;
  }finally{
    if(browser)await browser.close();
    stopRelay?.();
    if(server){if(!server.child.stdin.destroyed)server.child.stdin.end('\n');await server.finished;}
    if(turn.exitCode===null){
      const ended=once(turn,'exit');turn.kill('SIGTERM');await Promise.race([ended,delay(1500)]);
      if(turn.exitCode===null&&turn.signalCode===null)turn.kill('SIGKILL');
    }
  }
};
