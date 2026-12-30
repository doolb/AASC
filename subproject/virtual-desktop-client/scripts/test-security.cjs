'use strict';
// 服务端只接入工作站内存替身。即使从 Windows 开发机运行也不能触发系统操作。
const assert=require('node:assert/strict');
const path=require('node:path');
const {withFixture,launch}=require('./test-files.cjs');
const {check}=require('./test-assistance.cjs');
async function controls(host,{owner,guest,connect,click,text,action,empty,cancelOnce}){
  const ask=async()=>{
    await text(owner,'assistPending','guard');
    await text(owner,'assistPending','临时静音');
    await text(owner,'assistPending','断开锁屏');
    await action(owner,'assistPending','同意本次');
  };
  const emptyPeers=async()=>{
    // 同意申请后，管理页可能暂时清空了待审核列表，但还没收到正在共享的成员。
    // 等断开后的下一次宿主轮询确认资源已释放，避免同一申请人撞上上一轮的占用保护。
    const events=await owner.createCDPSession();
    try{
      await events.send('Network.enable');
      await new Promise((resolve,reject)=>{
        const timeout=setTimeout(()=>reject(new Error('宿主未确认协助会话释放')),15000);
        events.on('Network.webSocketFrameReceived',({response})=>{
          if(response.opcode!==1)return;
          try{
            const message=JSON.parse(response.payloadData);
            if(message.type!=='assist.current')return;
            const state=JSON.parse(message.data);
            if(!state.enabled||state.pending.length||state.peers.length)return;
            clearTimeout(timeout);resolve();
          }catch(error){clearTimeout(timeout);reject(error);}
        });
      });
      await empty(owner,'assistPending');await empty(owner,'assistPeers');
    }finally{await events.detach();}
  };
  const open=async()=>{
    await connect(guest,host.guard);await ask();await text(guest,'connectionBadge','已连接');
    assert(!(await guest.$eval('#workstationTools',n=>n.hidden)));
    await guest.$eval('#workstationTools',n=>n.open=true);
    await click(guest,'securityRefresh');await text(guest,'workstationNote','默认输出未静音');
  };
  assert(await owner.$eval('#workstationTools',n=>n.hidden));
  const native=launch('dotnet',['run','--project','tests/PluginSessionSmoke/PluginSessionSmoke.csproj','-c','Release','--','--security-client'],
    path.join(__dirname,'..'),'VD_SECURITY_NATIVE ');
  native.child.stdin.end(JSON.stringify({ticket:host.guard,port:host.port})+'\n');
  const ready=native.info;ready.catch(()=>{});
  await ask();assert.equal(await ready,'OK');assert.equal(await native.finished,0);
  await emptyPeers();
  await open();await text(guest,'workstationNote','未锁定');
  assert(await guest.$eval('#sleep',n=>n.disabled));
  cancelOnce();await click(guest,'securityLock');
  assert(await guest.$eval('#workstationNote',n=>n.textContent.includes('未锁定')));
  await click(guest,'securityArm');await text(guest,'securityArm','取消断开锁屏');
  await click(guest,'securityArm');await text(guest,'workstationNote','已取消');
  await click(guest,'securityMute');await text(guest,'securityMute','恢复原输出');
  await click(guest,'securityMute');await text(guest,'workstationNote','已恢复');
  await click(guest,'securityMute');await text(guest,'securityMute','恢复原输出');
  await click(guest,'disconnect');await emptyPeers();
  await guest.waitForFunction(()=>!document.getElementById('connect').disabled);
  await open();await text(guest,'workstationNote','未锁定');
  await click(guest,'securityLock');await text(guest,'status','已确认锁定');
  await emptyPeers();await open();await text(guest,'workstationNote','已锁定');
  assert(await guest.$eval('#securityLock',n=>n.disabled));
  console.log('原生及双页协助审批、普通权限隔离、锁屏取消、临时静音恢复、重连和系统锁定回读通过');
}
withFixture(host=>check(host,tools=>controls(host,tools))).catch(e=>{
  console.error(e.name,e.message.replace(/vda1\.[\w-]+/g,'[已隐藏]').slice(0,140));
  console.error(e.stack.split('\n').filter(line=>/test-(?:security|assistance)\.cjs:/.test(line)).slice(-4).join('\n'));
  process.exitCode=1;
});
