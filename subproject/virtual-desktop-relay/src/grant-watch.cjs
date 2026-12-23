'use strict';

const { WebSocket, WebSocketServer } = require('ws');
const { fingerprint } = require('./directory.cjs');
const { requestBudget } = require('./request-limits.cjs');

// 宿主只监听自己的控制配对。该连接不登记在线地址，也不能转发客户端命令。
function grantWatch(directory) {
  const wss=new WebSocketServer({noServer:true,maxPayload:1024,perMessageDeflate:false});
  const budget=requestBudget(8,64);
  function active(ws) {
    return ws.readyState===WebSocket.OPEN && Date.now()<ws.expiresAt &&
      ws.bufferedAmount<4096 && directory.canControl(ws.controller,ws.host);
  }
  function pulse(ws) {
    if(!active(ws)){ws.terminate();return;}
    ws.send(JSON.stringify({type:'grant.active'}));
  }
  function upgrade(request,socket,head,host,certExpiresAt) {
    if(request.headers.origin||!host||directory.devices.get(host)?.role!=='host'||!directory.isDeviceAccountActive(host)||!budget(host)||
       wss.clients.size>=128||[...wss.clients].filter(item=>item.host===host).length>=4){
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');return;
    }
    const expiresAt=Number.isFinite(certExpiresAt)?certExpiresAt:Date.parse(request.socket.getPeerCertificate().valid_to);
    if(!Number.isFinite(expiresAt)||Date.now()>expiresAt){
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');return;
    }
    wss.handleUpgrade(request,socket,head,ws=>{
      ws.host=host;ws.expiresAt=expiresAt;
      ws.on('error',()=>{});
      const deadline=setTimeout(()=>ws.terminate(),5000);
      ws.once('close',()=>clearTimeout(deadline));
      ws.on('message',(buffer,binary)=>{
        try{
          if(binary||ws.controller)throw new Error('invalid_message');
          const message=JSON.parse(buffer.toString('utf8'));
          if(message?.type!=='grant.watch'||Object.keys(message).length!==2)throw new Error('invalid_message');
          ws.controller=fingerprint(message.controller);
          clearTimeout(deadline);
          const unwatch=directory.watchControl(ws.controller,host,()=>ws.terminate());
          ws.once('close',unwatch);
          pulse(ws);
        }catch{ws.terminate();}
      });
    });
  }
  const interval=setInterval(()=>{
    for(const ws of wss.clients)if(ws.controller)pulse(ws);
  },4000);
  interval.unref();
  return {
    upgrade,
    revoke(identity,host) {
      for(const ws of wss.clients){
        if((ws.host===identity||ws.controller===identity)&&(!host||ws.host===host))ws.terminate();
      }
    },
    close() {
      clearInterval(interval);
      for(const ws of wss.clients)ws.terminate();
      wss.close();
    }
  };
}

module.exports={grantWatch};
