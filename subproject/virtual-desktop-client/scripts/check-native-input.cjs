const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
// 系统路由段由 SetCursorPos/SendInput 产生，其余段补充验证消息处理与边界。
const file=process.argv[2]||path.join(__dirname,'../artifacts/native-input-records.json');
const records=JSON.parse(fs.readFileSync(file,'utf8'));
const reportPath=process.argv[3]||path.join(__dirname,'../../virtual-desktop-streamer/artifacts/input-ui-test.json');
const report=JSON.parse(fs.readFileSync(reportPath,'utf8').replace(/^\uFEFF/,''));
assert.equal(report.systemPointerRouting,true,'缺少真实系统鼠标路由验证');
// 两台机器时钟可能有偏差；系统路由是会话内首组八个按钮事件，以消息顺序划分。
let systemButtonCount=0;
const systemEnd=records.findIndex(item=>{if(item.kind==='MouseDown'||item.kind==='MouseUp')systemButtonCount++;return systemButtonCount===8;});
assert.ok(systemEnd>=0,'系统按钮消息不足');
const systemRecords=records.slice(0,systemEnd+1);
const systemButtons=systemRecords.filter(item=>item.kind==='MouseDown'||item.kind==='MouseUp');
assert.deepEqual(systemButtons.map(item=>[item.kind,item.code]),[['MouseDown',1],['MouseUp',1],['MouseDown',1],['MouseUp',1],['MouseDown',2],['MouseUp',2],['MouseDown',3],['MouseUp',3]]);
assert.ok(systemRecords.some(item=>item.kind==='MouseMove'&&Math.abs(item.x-.25)<.003&&Math.abs(item.y-.75)<.003),'系统鼠标未转发对应位置');
const start=records.findIndex(item=>item.kind==='MouseDown');assert.ok(start>=0);
const buttons=records.filter(item=>item.kind==='MouseDown'||item.kind==='MouseUp');
assert.deepEqual(buttons.slice(0,8).map(item=>[item.kind,item.code]),[['MouseDown',1],['MouseUp',1],['MouseDown',1],['MouseUp',1],['MouseDown',2],['MouseUp',2],['MouseDown',3],['MouseUp',3]]);
const move=records.slice(0,start).findLast(item=>item.kind==='MouseMove');assert.ok(Math.abs(move.x-.25)<.003&&Math.abs(move.y-.75)<.003,'有效画面坐标偏移');
const down=records.findIndex(item=>item.kind==='KeyDown'&&item.code===17);
const up=records.findIndex((item,index)=>index>down&&item.kind==='KeyUp'&&item.code===17);
assert.ok(up>down);assert.ok(!records.slice(down,up).some(item=>item.type==='input.release'),'普通鼠标抬起错误释放 Ctrl');
assert.ok(records.some(item=>item.kind==='MouseMove'&&item.x===0&&item.y===0),'拖出画面没有边界钳制');
// 新版 HWND 验证报告显式记录滚轮刻度，兼容原来每格 1 的录制样例。
const tick=report.wheelStep??1;
assert.ok([1,15].includes(tick),'未知滚轮档位');
assert.ok(records.some(item=>item.kind==='Scroll'&&item.x===tick));assert.ok(records.some(item=>item.kind==='Scroll'&&item.y===tick));
if(report.verifySideChord===true){
 const sideChord=records.slice(records.findLastIndex(item=>item.kind==='KeyDown'&&item.code===17))
  .filter(item=>item.kind!=='MouseMove').slice(0,4);
 assert.deepEqual(sideChord.map(item=>[item.kind,item.code]),[['KeyDown',17],['MouseDown',4],['MouseUp',4],['KeyUp',17]],'小窗组合侧键不完整');
}
assert.ok(records.some(item=>item.kind==='MouseRelative'&&Math.abs(item.x-25)<=1&&Math.abs(item.y-12)<=1),'相对模式位移缺失');
for(const code of [4,5])assert.ok(buttons.some(item=>item.kind==='MouseUp'&&item.code===code),'侧键缺少抬起');
const layoutMoves=records.slice(records.findLastIndex(item=>item.kind==='MouseRelative')+1).filter(item=>item.kind==='MouseMove');
assert.equal(report.pointerProbe.layouts.length,4);
let layoutIndex=0;
for(const layout of report.pointerProbe.layouts){
 const index=layoutMoves.findIndex((position,index)=>index>=layoutIndex&&Math.abs(position.x-layout.expectedX)<.003&&Math.abs(position.y-layout.expectedY)<.003);
 assert.ok(index>=0,'布局对应位置缺失：'+layout.layout);layoutIndex=index+1;
}
console.log('Native HWND: coordinates, double click, three buttons, side buttons, both wheels, Ctrl+click, drag and release passed');
