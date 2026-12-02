const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const {spawn}=require('node:child_process');

// 仅保存JSON结果；临时配置在finally恢复，视频经既有WS测试脚本直接送解码器stdin。
async function main() {
  const [url,tokenFile,reportDirectory,ffmpeg]=process.argv.slice(2);
  if(!ffmpeg)throw new Error('url token-file report-directory ffmpeg required');
  fs.mkdirSync(reportDirectory,{recursive:true});
  const report={passed:false,results:[]};let previous;
  async function configure(value) {
    return new Promise((resolve,reject)=>{
      const socket=new WebSocket(url);let ready=false;
      const timer=setTimeout(()=>done(new Error('configuration deadline')),15000);
      function done(error,result){clearTimeout(timer);socket.close();error?reject(error):resolve(result);}
      socket.onopen=()=>socket.send(JSON.stringify({type:'session.authenticate',protocol:2,token:fs.readFileSync(tokenFile,'utf8')}));
      socket.onerror=()=>done(new Error('configuration socket failed'));
      socket.onmessage=event=>{
        if(typeof event.data!=='string')return;const reply=JSON.parse(event.data);
        if(reply.type==='operation.error'||reply.type==='session.error')return done(new Error(reply.error));
        if(reply.type!=='config.current')return;
        const current=JSON.parse(reply.data);
        if(!ready){ready=true;if(!value)return done(null,current);socket.send(JSON.stringify({type:'config.set',scope:'video.resolution',...value}));return;}
        if(reply.scope==='video.resolution')done(null,current);
      };
    });
  }
  async function run(args) {
    await new Promise((resolve,reject)=>{const child=spawn(process.execPath,args,{env:{...process.env,VD_DIRECT_SECONDS:process.env.VD_SCALE_SECONDS||'5'},stdio:'inherit'});child.on('error',reject);child.on('exit',code=>code===0?resolve():reject(new Error('WS decoder test failed: '+code)));});
  }
  try {
    previous=await configure();
    for(const name of ['source','1080p','900p','720p','540p','360p','custom']) {
      const config={encodingResolution:name,maxWidth:name==='custom'?1024:0,maxHeight:name==='custom'?768:0};
      await configure(config);const file=path.join(reportDirectory,name+'.json');
      await run([path.join(__dirname,'test-direct-websocket.cjs'),url,tokenFile,file,ffmpeg]);
      const result=JSON.parse(fs.readFileSync(file));assert.ok(result.passed);
      assert.equal(result.samples.at(-1).encodingResolution,name);
      assert.equal(result.nvdec.width,result.samples.at(-1).width);assert.equal(result.nvdec.height,result.samples.at(-1).height);
      if(name!=='source') {
        const source=report.results[0];let bounds={ '1080p':[1920,1080],'900p':[1600,900],'720p':[1280,720],'540p':[960,540],'360p':[640,360],custom:[1024,768]}[name];
        if(name!=='custom' && source.height>source.width)bounds=bounds.slice().reverse();
        const ratio=Math.min(1,bounds[0]/source.width,bounds[1]/source.height);
        assert.equal(result.nvdec.width,Math.floor(source.width*ratio/2)*2);assert.equal(result.nvdec.height,Math.floor(source.height*ratio/2)*2);
      }
      report.results.push({name,width:result.nvdec.width,height:result.nvdec.height,frames:result.nvdec.frames,bytes:result.bytes,seconds:result.seconds,pixelsMatch:result.pixelsMatch});
    }
    report.passed=true;
  } catch(error){report.error=error.stack;process.exitCode=1;}
  finally {
    if(previous)try{await configure({encodingResolution:previous.encodingResolution,maxWidth:previous.maxWidth,maxHeight:previous.maxHeight});report.restored=true;}catch(error){report.passed=false;report.restoreError=error.message;process.exitCode=1;}
    fs.writeFileSync(path.join(reportDirectory,'matrix.json'),JSON.stringify(report,null,2));
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
