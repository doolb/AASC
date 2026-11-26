const assert=require('node:assert/strict');
const fs=require('node:fs');
const WebSocket=require('ws');
// 实际宿主回归：只输出帧数量和尺寸，不把令牌或桌面内容写入报告。
const [url,tokenPath]=process.argv.slice(2);
if(!url||!tokenPath)throw new Error('用法：npm run test:unified:protocol -- <ws://宿主:端口/session> <私有令牌文件>');
const socket=new WebSocket(url);
let chunks=0,bytes=0,image=false,ready=false,snapshotRequested=false,stopping=false;
const finish=(error)=>{
 clearInterval(ping);clearTimeout(deadline);
 if(error){console.error(error.message);process.exitCode=1;socket.terminate();return;}
 console.log(JSON.stringify({passed:true,chunks,bytes,checks:['v2-auth','host-native-h264','fmp4','host-snapshot-during-video','stop']}));socket.close();
};
const ping=setInterval(()=>{if(socket.readyState===WebSocket.OPEN)socket.send(JSON.stringify({type:'session.ping'}));},5000);
const deadline=setTimeout(()=>finish(new Error('原协议视频/截图回归超时')),45000);
socket.on('open',()=>socket.send(JSON.stringify({type:'session.authenticate',protocol:2,token:fs.readFileSync(tokenPath,'utf8').trim()})));
socket.on('message',(data,binary)=>{
 try {
  if(binary){
   if(data[0]===2){if(chunks===0)assert(data.includes(Buffer.from('ftyp')),'缺少 MP4 文件头');chunks++;bytes+=data.length-1;}
   if(data[0]===3){assert.equal(data.readUInt16BE(1),0xffd8);assert.equal(data.readUInt16BE(data.length-2),0xffd9);image=true;}
   if(chunks>=15&&ready&&!snapshotRequested){snapshotRequested=true;socket.send(JSON.stringify({type:'desktop.snapshot',id:'during-video'}));}
   if(image&&!stopping){stopping=true;socket.send(JSON.stringify({type:'video.stop'}));socket.send(JSON.stringify({type:'session.ping',id:'after-stop'}));}
   return;
  }
  const message=JSON.parse(data);
  if(message.type==='session.ready')socket.send(JSON.stringify({type:'video.start'}));
  if(message.type==='video.format')assert.match(message.data,/avc1\./);
  if(message.type==='video.ready')ready=true;
  if(message.type==='session.pong'&&message.id==='after-stop')finish();
  if(message.type==='session.error'||message.type==='operation.error')throw new Error(message.error);
 }catch(error){finish(error);}
});
socket.on('error',finish);
socket.on('close',()=>{if(!stopping&&process.exitCode!==1)finish(new Error('回归完成前会话断开'));});
