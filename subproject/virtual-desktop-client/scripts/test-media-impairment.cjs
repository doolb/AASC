'use strict';

const assert=require('node:assert/strict');
const fs=require('node:fs');

function isolated(){
  // /sys 可能来自父挂载。以本命名空间的 proc 网络表为准，不能仅凭用户名运行。
  const local=fs.readFileSync('/proc/net/dev','utf8').split('\n').slice(2)
    .map(line=>line.split(':')[0].trim()).filter(Boolean).sort();
  assert.equal(process.pid,1);assert.equal(process.getuid(),0);
  assert.deepEqual(local,['lo','vdmedia']);
}

async function withLoss(nft,observe){
  isolated();
  const table='vd_media_quality';
  nft('add','table','inet',table);
  try{
    nft('add','chain','inet',table,'out','{ type filter hook output priority -10; policy accept; }');
    nft('add','rule','inet',table,'out','ip saddr 10.254.8.0/24 ip daddr 10.254.8.0/24 udp length 500-1500 numgen inc mod 13 0 counter drop');
    const result=await observe();
    assert.match(nft('list','chain','inet',table,'out'),/packets [1-9][0-9]* bytes/);
    return result;
  }finally{nft('delete','table','inet',table);}
}

// 只能由空网络命名空间内的合成媒体脚本调用。只影响两个虚拟测试地址之间的大 UDP 包。
module.exports=async function impairment(page,nft){
  isolated();
  const snapshot=()=>page.evaluate(()=>{
    const ctx=window.testRoute,text=document.getElementById('rtcMetrics').textContent;
    const number=regex=>{const match=text.match(regex);return match?Number(match[1]):null;};
    return {target:ctx.rates.at(-1),targetShown:number(/视频目标 ([\d.]+) Mbps/),
      mbps:number(/视频接收 ([\d.]+) Mbps/),loss:number(/区间丢包 ([\d.]+)%/),
      frames:ctx.displayed,peers:ctx.peers.length,warning:text.includes('近期丢包偏高')};
  });
  const wait=async(accept,label,timeout=24000)=>{
    const end=Date.now()+timeout;
    let last;
    while(Date.now()<end){
      last=await snapshot();
      if(accept(last)&&last.targetShown===Number((last.target/1e6).toFixed(2)))return last;
      await new Promise(resolve=>setTimeout(resolve,150));
    }
    throw new Error(label+' 未达预期 '+JSON.stringify(last));
  };
  const before=await wait(p=>p.target>350000&&p.mbps>0&&p.loss===0&&!p.warning,'稳定基线');
  const impaired=await withLoss(nft,()=>wait(p=>p.warning&&p.loss>2&&p.mbps>0&&p.target<before.target,'丢包和降档'));
  const clearedAt=Date.now();
  // 去掉干扰后下一次反馈仍可能含旧丢包，必须等待逐级恢复到最初预算，不能只看首次上调。
  const recovered=await wait(p=>!p.warning&&p.loss===0&&p.mbps>0&&p.target>=before.target&&p.frames>impaired.frames,'清除丢包后的恢复',200000);
  const minimum=await page.evaluate(()=>Math.min(...window.testRoute.rates));
  console.log('最低目标 '+minimum+' bps，恢复至初始预算耗时 '+(Date.now()-clearedAt)+' ms');
  assert.equal(before.peers,recovered.peers);
  console.log('同一条 WebRTC 会话的初始、丢包和恢复采样',JSON.stringify([before,impaired,recovered]));
  console.log('宿主配置目标会调整。固定的合成关键帧不会根据该目标重编码。');
};

// 按接收器实际观测切换条件。仅通过管道确认阶段，不用固定的延时推断是否收到了报告。
module.exports.native=async function native(child,nft,input){
  isolated();
  const lines=require('node:readline').createInterface({input:child.stdout});
  const stream=lines[Symbol.asyncIterator]();
  const stage=async expected=>{
    for(;;){
      const {value,done}=await stream.next();
      assert(!done,'接收器未返回 '+expected);
      if(!value.startsWith('VD_RTC_STAGE '))continue;
      assert.equal(value,'VD_RTC_STAGE '+expected);
      return;
    }
  };
  try{
    child.stdin.write(input);
    await stage('baseline');
    await withLoss(nft,async()=>{
      child.stdin.write('ok\n');
      await stage('impaired');
    });
    child.stdin.end('ok\n');
  }finally{lines.close();}
};
