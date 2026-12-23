'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {randomBytes}=require('node:crypto');
const {setTimeout:delay}=require('node:timers/promises');

// 仅在独立 Chromium 页触发一次指定故障。校验当前消息类型，绝不记录凭据或上传内容。
async function interrupt(page,type,outcome){
  await page.evaluate((type,outcome)=>{
    const send=WebSocket.prototype.send;
    WebSocket.prototype.send=function(payload){
      if(typeof payload!=='string')return send.call(this,payload);
      const message=JSON.parse(payload);
      if(message.type!==type||type==='file.write'&&message.fileOffset!==65536)return send.call(this,payload);
      WebSocket.prototype.send=send;
      if(outcome==='close'){this.close();return;}
      if(outcome==='pause'){
        document.querySelector('#fileHistory article[data-state="发送中"] button').click();
        return send.call(this,payload);
      }
      // 让宿主保留真实暂存任务，客户端收到错误后必须仍能通过原通道完成取消。
      const data=JSON.stringify({type:'file.error',id:message.id,error:outcome});
      queueMicrotask(()=>this.dispatchEvent(new MessageEvent('message',{data})));
    };
  },type,outcome);
}

module.exports=async({page,fixture,local,choose,press,wait,summary,visible})=>{
  const {inbox,outbox,staging,ticket}=fixture;
  const name='故障恢复.bin',file=path.join(local,name),bytes=randomBytes(262147);
  await fs.writeFile(file,bytes,{flag:'wx'});
  const clear=async()=>{await page.click('#fileClear');await visible('all',[]);};
  const hint=async text=>page.waitForFunction(text=>document.getElementById('fileHint').textContent.includes(text),{},text);
  const intact=async()=>{
    for(let i=0;i<100&&(await fs.readdir(staging)).length;i++)await delay(50);
    assert.deepEqual(await fs.readdir(staging),[]);
    assert(!(await fs.readdir(inbox)).includes(name));
    assert((await fs.readFile(file)).equals(bytes));
  };
  const long=path.join(local,'a'.repeat(129)+'.txt');
  await fs.writeFile(long,'test',{flag:'wx'});
  await choose([long]);await hint('名称无效');await visible('all',[]);
  assert.equal(await fs.readFile(long,'utf8'),'test');

  const changed='变更后重试.bin',remote=path.join(outbox,changed);
  await fs.writeFile(remote,'before',{flag:'wx'});
  const refresh=async()=>{
    await page.click('#fileList');
    await page.waitForFunction(name=>[...document.querySelectorAll('#fileOutbox button')].some(b=>b.textContent.includes(name)),{},changed);
  };
  const download=()=>page.evaluate(name=>[...document.querySelectorAll('#fileOutbox button')].find(b=>b.textContent.includes(name)).click(),changed);
  await refresh();
  await fs.writeFile(remote,bytes);
  await download();await wait(changed,'失败');await hint('文件已改变');
  await visible('other',[changed]);await clear();
  await refresh();await download();await wait(changed,'已接收，待保存');await summary(changed,bytes);
  assert((await fs.readFile(remote)).equals(bytes));await clear();

  for(const [error,expected] of [['file_space','空间不足'],['access_denied','权限失效'],['file_permission','目录权限不足']]){
    await interrupt(page,'file.write',error);await choose([file]);
    await wait(name,'失败');await hint(expected);await visible('other',[name]);
    await intact();await clear();
  }
  await interrupt(page,'file.write','pause');await choose([file]);await wait(name,'已暂停');
  await interrupt(page,'file.resume','file_missing');await press(name,'继续');
  await wait(name,'失败');await hint('任务不存在');await intact();await clear();
  console.log('过长名称、真实文件变更及刷新重试、模拟空间不足、权限撤回、目录拒绝和不可续传均未留下暂存或误报成功');

  // 已收到第一块确认后关闭真实回环 WebSocket。旧任务和旧句柄不能带到重连会话。
  await interrupt(page,'file.write','close');await choose([file]);
  await page.waitForFunction(()=>document.getElementById('connectionBadge').textContent==='未连接'&&
    document.getElementById('fileHome').hidden&&document.getElementById('fileUpload').disabled);
  await hint('断开后未完成任务须重新选择');await intact();
  assert(!await page.$('#fileHistory article'));
  if(await page.$eval('#homePanel',n=>n.hidden)){
    if(await page.$eval('#toolDrawer',n=>n.hidden))await page.click('#toggleTools');
    await page.click('#sessionBack');
  }
  await page.evaluate(token=>{document.getElementById('token').value=token;},ticket);
  await page.click('#connect');await page.waitForFunction(()=>!document.getElementById('fileUpload').disabled);
  await page.click('#toggleTools');await page.click('#sessionBack');await page.click('#fileHome');
  await page.waitForSelector('#fileTools[open] #fileUpload',{visible:true});await visible('all',[]);
  await choose([file]);await wait(name,'已发送');await summary(name,bytes);
  assert((await fs.readFile(path.join(inbox,name))).equals(bytes));
  assert((await fs.readFile(file)).equals(bytes));await clear();
  console.log('传输中断开回环连接、服务端回收、重新认证和重选源文件后完整发送通过');
};
