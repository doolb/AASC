const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
// 消息来自 Windows 实际 HWND 事件，不用静态源码匹配代替行为验证。
const file=process.argv[2]||path.join(__dirname,'../artifacts/native-input-records.json');
const records=JSON.parse(fs.readFileSync(file,'utf8'));
const start=records.findIndex(item=>item.kind==='MouseDown');assert.ok(start>=0);
const buttons=records.filter(item=>item.kind==='MouseDown'||item.kind==='MouseUp');
assert.deepEqual(buttons.slice(0,8).map(item=>[item.kind,item.code]),[['MouseDown',1],['MouseUp',1],['MouseDown',1],['MouseUp',1],['MouseDown',2],['MouseUp',2],['MouseDown',3],['MouseUp',3]]);
const move=records.find(item=>item.kind==='MouseMove');assert.ok(Math.abs(move.x-.25)<.003&&Math.abs(move.y-.75)<.003,'有效画面坐标偏移');
const down=records.findIndex(item=>item.kind==='KeyDown'&&item.code===17);
const up=records.findIndex((item,index)=>index>down&&item.kind==='KeyUp'&&item.code===17);
assert.ok(up>down);assert.ok(!records.slice(down,up).some(item=>item.type==='input.release'),'普通鼠标抬起错误释放 Ctrl');
assert.ok(records.some(item=>item.kind==='MouseMove'&&item.x===0&&item.y===0),'拖出画面没有边界钳制');
assert.ok(records.some(item=>item.kind==='Scroll'&&item.x===1));assert.ok(records.some(item=>item.kind==='Scroll'&&item.y===1));
assert.ok(records.some(item=>item.kind==='MouseRelative'&&Math.abs(item.x-25)<=1&&Math.abs(item.y-12)<=1),'相对模式位移缺失');
for(const code of [4,5])assert.ok(buttons.some(item=>item.kind==='MouseUp'&&item.code===code),'侧键缺少抬起');
for(const position of records.filter(item=>item.kind==='MouseMove').slice(-4))assert.ok(Math.abs(position.x-.25)<.003&&Math.abs(position.y-.75)<.003,'布局切换后坐标偏移');
console.log('Native HWND: coordinates, double click, three buttons, side buttons, both wheels, Ctrl+click, drag and release passed');
