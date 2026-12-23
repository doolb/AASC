'use strict';

// 文件均在本轮回环插件的随机临时目录。短片和 PNG 由本机 FFmpeg 的测试源生成，不访问用户媒体。
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {randomBytes}=require('node:crypto');
const {promisify}=require('node:util');
const {execFile}=require('node:child_process');
const {setTimeout:delay}=require('node:timers/promises');
const run=promisify(execFile);

module.exports=async({page,fixture,local,sha})=>{
  const {inbox,outbox,staging}=fixture;
  const names=['断点.bin','中止.bin','测试图.png','短片.mp4','空白.txt'];
  const paths=names.map(name=>path.join(local,name));
  await fs.writeFile(paths[0],randomBytes(786449),{flag:'wx'});
  await fs.writeFile(paths[1],randomBytes(524309),{flag:'wx'});
  await run('ffmpeg',['-nostdin','-v','error','-n','-f','lavfi','-i','testsrc2=size=320x180:rate=8',
    '-frames:v','1','-threads','1',paths[2],'-frames:v','12','-threads','1','-an','-c:v','mpeg4',paths[3]],{timeout:30000});
  await fs.writeFile(paths[4],'',{flag:'wx'});
  const sources=await Promise.all(paths.map(p=>fs.readFile(p)));
  assert.equal(sources[2].toString('hex',0,8),'89504e470d0a1a0a');
  assert.equal(sources[3].toString('ascii',4,8),'ftyp');
  const choose=async files=>{
    const [chooser]=await Promise.all([page.waitForFileChooser(),page.click('#fileUpload')]);
    await chooser.accept(files);
  };
  const wait=async(name,state)=>page.waitForFunction((name,state)=>[...document.querySelectorAll('#fileHistory article')].some(card=>
    card.querySelector('progress').getAttribute('aria-label')===name&&card.dataset.state===state),{},name,state);
  const press=async(name,label)=>page.evaluate((name,label)=>{
    const card=[...document.querySelectorAll('#fileHistory article')].find(c=>c.querySelector('progress').getAttribute('aria-label')===name);
    const button=[...card.querySelectorAll('button')].find(b=>b.textContent===label&&!b.hidden&&!b.disabled);
    if(card.hidden||!button)throw new Error('任务操作不可用 '+label);
    button.click();
  },name,label);
  const visible=async(group,expected)=>{
    await page.select('#fileFilter',group);
    const rows=await page.$$eval('#fileHistory article',cards=>cards.filter(c=>c.offsetWidth).map(c=>c.querySelector('progress').getAttribute('aria-label')));
    assert.deepEqual(rows.sort(),expected.slice().sort());
    assert.equal(await page.$eval('#fileEmpty',n=>!n.hidden),!expected.length);
  };
  const summary=async(name,content)=>{
    const state=await page.evaluate(name=>{
      const card=[...document.querySelectorAll('#fileHistory article')].find(c=>c.querySelector('progress').getAttribute('aria-label')===name);
      return [card.querySelector('progress').value,card.querySelector('small').textContent,
        card.querySelector('p').textContent.replace(/[,\s\u202f]/g,'')];
    },name);
    assert.equal(state[0],1);assert.equal(state[1],'SHA-256 '+sha(content));
    assert(state[2].endsWith(content.length+'/'+content.length+'B'));
  };
  // 第二块发出时点暂停，保持传输内容与应答不变。避免按机器快慢猜测暂停时机。
  await page.evaluate(names=>{
    const send=WebSocket.prototype.send;
    const waiting=new Set(names);
    WebSocket.prototype.send=function(payload){
      if(typeof payload==='string'){
        const message=JSON.parse(payload);
        if(message.type==='file.write'&&message.fileOffset===65536){
          const current=document.querySelector('#fileHistory article[data-state="发送中"]');
          const name=current?.querySelector('progress').getAttribute('aria-label');
          if(waiting.delete(name))current.querySelector('button').click();
          if(!waiting.size)WebSocket.prototype.send=send;
        }
      }
      return send.call(this,payload);
    };
  },names.slice(0,2));
  await choose(paths);
  for(const name of names.slice(0,2))await wait(name,'已暂停');
  for(const name of names.slice(2))await wait(name,'已发送');
  await visible('active',names.slice(0,2));
  for(const text of await page.$$eval('#fileHistory article:not([hidden]) p',ps=>ps.map(p=>p.textContent))){
    assert(text.replace(/[,\s\u202f]/g,'').includes('131072/'));
  }
  await press(names[1],'取消此项');await wait(names[1],'已取消');
  await visible('other',[names[1]]);await visible('sent',names.slice(2));
  assert(!(await fs.readdir(inbox)).includes(names[1]));
  for(let i=2;i<names.length;i++){
    await summary(names[i],sources[i]);
    assert((await fs.readFile(path.join(inbox,names[i]))).equals(sources[i]));
  }
  await visible('received',[]);
  await page.click('#fileClear');
  await visible('active',[names[0]]);
  await press(names[0],'继续');await wait(names[0],'已发送');
  await visible('sent',[names[0]]);await summary(names[0],sources[0]);
  assert((await fs.readFile(path.join(inbox,names[0]))).equals(sources[0]));
  await choose([paths[2]]);await wait(names[2],'失败');
  await visible('other',[names[2]]);
  assert.match(await page.$eval('#fileHint',n=>n.textContent),/同名/);
  await visible('sent',[names[0]]);
  const downloads=[];
  for(const i of [0,2,3,4]){
    const name='取回-'+names[i];downloads.push(name);
    await fs.copyFile(path.join(inbox,names[i]),path.join(outbox,name),fs.constants.COPYFILE_EXCL);
  }
  await page.click('#fileList');
  await page.waitForFunction(()=>document.querySelectorAll('#fileOutbox button').length>=5);
  await visible('received',[]);
  for(const i of [0,2,3,4]){
    const name='取回-'+names[i];
    await page.evaluate(name=>[...document.querySelectorAll('#fileOutbox button')].find(b=>b.textContent.startsWith('接收 '+name+' ·')).click(),name);
    await wait(name,'已接收，待保存');await summary(name,sources[i]);
    await press(name,'另存到本机');
    const result=path.join(local,name);
    for(let step=0;step<100;step++){
      if((await fs.stat(result).catch(()=>null))?.size===sources[i].length)break;
      await delay(100);
    }
    assert((await fs.readFile(result)).equals(sources[i]));
  }
  await visible('received',downloads);
  assert.match(await page.$eval('#fileHistory article p',p=>p.textContent),/写盘结果请查看下载列表/);
  await page.click('#fileClear');await visible('all',[]);
  for(const [i,p] of paths.entries())assert((await fs.readFile(p)).equals(sources[i]));
  assert.deepEqual(await fs.readdir(staging),[]);
  console.log('双任务各暂停于 131072 B、取消与继续分离、清除保留活动项、失败归类及四类双向 SHA-256 通过，字节',sources.map(b=>b.length));
  await require('./test-web-file-failures.cjs')({page,fixture,local,choose,press,wait,summary,visible});
};
