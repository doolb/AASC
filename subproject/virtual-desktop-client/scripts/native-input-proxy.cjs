const fs=require('node:fs');
const path=require('node:path');
const {WebSocket,WebSocketServer}=require('ws');
// 仅供实机回归：转发认证与媒体，截获输入，不让同桌面测试产生自反馈。测试完成必须退出。
const output=path.resolve(process.argv[2]||path.join(__dirname,'../artifacts/native-input-records.json'));
fs.mkdirSync(path.dirname(output),{recursive:true});
const server=new WebSocketServer({host:process.env.VD_TEST_PROXY_LISTEN||'127.0.0.1',port:38961});
server.on('connection',client=>{
 const records=[],pending=[];
 const upstream=new WebSocket('ws://192.168.1.101:38960/session');
 const timer=setTimeout(()=>{if(upstream.readyState!==WebSocket.OPEN){client.close();upstream.terminate();}},10000);
 upstream.on('open',()=>{clearTimeout(timer);for(const [data,binary] of pending)upstream.send(data,{binary});pending.length=0;});
 client.on('message',(data,binary)=>{
  try{
   if(!binary){const message=JSON.parse(String(data));if(message.type==='input.send'||message.type==='input.release'){records.push({...message,at:Date.now()});fs.writeFileSync(output,JSON.stringify(records));return;}}
   if(upstream.readyState===WebSocket.OPEN)upstream.send(data,{binary});else if(pending.length<16)pending.push([data,binary]);else client.close();
  }catch{client.close();upstream.close();}
 });
 upstream.on('message',(data,binary)=>{if(client.readyState===WebSocket.OPEN)client.send(data,{binary});});
 upstream.on('error',()=>client.close());client.on('error',()=>upstream.close());
 client.on('close',()=>{clearTimeout(timer);upstream.close();});upstream.on('close',()=>client.close());
});
console.log('Native input test proxy: port 38961; input is recorded, never injected');
