// 单方案的字段和校验对应 Shared/KeyMapping.cs。逐项拷贝可识别数据，避免把未知字段当成可执行动作。
const mappingSchema = (() => {
  const kinds = new Map(Object.entries({
    button:'单键或组合键',stick:'固定方向轮盘',freeStick:'自由行走摇杆',wheel:'双向滚轮',view:'3D 视角',
    macro:'定时宏',list:'列表功能夹',radial:'轮盘功能夹',show:'一键显隐',right:'按住切换右键',zoom:'临时放大',keyboard:'键盘输入'
  }));
  const catalog=new Map();
  function put(Label,VirtualKey,ScanCode) { catalog.set(Label,{Label,VirtualKey,ScanCode}); }
  [30,48,46,32,18,33,34,35,23,36,37,38,50,49,24,25,16,19,31,20,22,47,17,45,21,44]
    .forEach((scan,i)=>put(String.fromCharCode(65+i),65+i,scan));
  [11,2,3,4,5,6,7,8,9,10].forEach((scan,i)=>put(String(i),48+i,scan));
  const special={SPACE:[32,57],CTRL:[17,29],SHIFT:[16,42],ALT:[18,56],TAB:[9,15],ESC:[27,1],ENTER:[13,28],
    UP:[38,0xe048],LEFT:[37,0xe04b],DOWN:[40,0xe050],RIGHT:[39,0xe04d],BACKSPACE:[8,14],DELETE:[46,0xe053],HOME:[36,0xe047],
    END:[35,0xe04f],PGUP:[33,0xe049],PGDN:[34,0xe051],INSERT:[45,0xe052],WIN:[91,0xe05b]};
  for(const [name,[vk,scan]] of Object.entries(special))put(name,vk,scan);
  for(let i=1;i<=12;i++)put('F'+i,111+i,i<=10?58+i:76+i);
  ['LMB','RMB','MMB','X1','X2','WHEELUP','WHEELDOWN'].forEach((label,i)=>put(label,257+i,0));
  function check(pass,message='无效的按键方案') { if(!pass)throw new Error(message); }
  function numeric(value,min,max) {
    check(Number.isFinite(value)&&value>=min&&value<=max,'数值范围应为 '+min+' 至 '+max);
    return value;
  }
  function flag(value=false) { check(typeof value==='boolean'); return value; }
  function name(text,max=32) {
    check(typeof text==='string'&&text.trim()&&text.trim().length<=max&&!/[\u0000-\u001f\u007f-\u009f]/.test(text),'名称需为 1–'+max+' 个可见字符');
    return text.trim();
  }
  function keys(source,min=1) {
    check(Array.isArray(source)&&source.length>=min&&source.length<=4,'请输入 '+min+'–4 个按键');
    const result=source.map(k=>{
      const expected=catalog.get(k?.Label);
      check(expected && k.VirtualKey===expected.VirtualKey && k.ScanCode===expected.ScanCode,'按键或扫描码无效');
      return expected;
    });
    check(new Set(result).size===result.length,'组合中不能包含重复按键');
    return result;
  }
  const parse=text=>keys(text.split('+').map(k=>catalog.get(k.trim().toUpperCase())));
  function steps(source) {
    check(Array.isArray(source)&&source.length>0&&source.length<=32,'每个宏应有 1–32 步');
    let total=0;
    return source.map(({Keys,HoldMs,PauseMs})=>{
      check(Number.isInteger(HoldMs)&&Number.isInteger(PauseMs),'宏时间必须是整数毫秒');
      total+=numeric(HoldMs,16,5000)+numeric(PauseMs,0,5000);
      check(total<=30000,'宏总长不能超过 30 秒');
      return {Keys:keys(Keys),HoldMs,PauseMs};
    });
  }
  function parseSteps(text) {
    return steps(text.split(';').map(row=>{
      const m=/^([^@]+)(?:@(\d+)\/(\d+))?$/.exec(row.trim());
      check(m,'每步成对按下和抬起，请填写 CTRL+A@60/100;B@80/0');
      return {Keys:parse(m[1]),HoldMs:Number(m[2]??60),PauseMs:Number(m[3]??80)};
    }));
  }
  const folder=c=>c.Kind==='list'||c.Kind==='radial';
  const stick=c=>c.Kind==='stick'||c.Kind==='freeStick';
  const byteLength=value=>new TextEncoder().encode(JSON.stringify(value)).length;
  function scheme(raw) {
    check([1,2].includes(raw?.Version)&&Array.isArray(raw.Controls)&&raw.Controls.length<=64,'版本不兼容或超过 64 个控件');
    const ids=new Set();
    const Controls=raw.Controls.map(({Id,Kind,X,Y,Radius,Keys,Mode='hold',Steps=[],Group='',Title='',Opacity=1,SensitivityX=1,SensitivityY=1})=>{
      check(typeof Id==='string'&&/^[a-zA-Z0-9_-]{1,64}$/.test(Id)&&!ids.has(Id),'控件标识无效或重复');ids.add(Id);
      check(kinds.has(Kind)&&typeof Group==='string'&&typeof Title==='string');
      if(Title!=='')name(Title,24);
      const c={Id,Kind,X:numeric(X,0,1),Y:numeric(Y,0,1),Radius:numeric(Radius,.025,.25),Keys:keys(Keys,0),Mode,
        Steps:[],Group,Title,Opacity:numeric(Opacity,.1,1),SensitivityX:numeric(SensitivityX,.1,10),SensitivityY:numeric(SensitivityY,.1,10)};
      if(Kind==='macro')c.Steps=steps(Steps);
      else check(Array.isArray(Steps)&&Steps.length===0,'只有宏能包含步骤');
      if(Kind==='button'){
        check(c.Keys.length>0&&['hold','tap','toggle','drag'].includes(Mode));
        check(Mode!=='toggle'||c.Keys.every(k=>k.VirtualKey<262),'滚轮不能锁定');
      }else{
        check(Mode==='hold');
        if(stick(c))check(c.Keys.length===4&&c.Keys.every(k=>k.ScanCode),'轮盘按上、左、下、右填写 4 个键盘按键');
        else check(c.Keys.length===0);
      }
      if(folder(c)||Kind==='show'||Kind==='freeStick')check(Group==='','此控件不能放入功能夹');
      return c;
    });
    check(Controls.filter(c=>c.Kind==='freeStick').length<=1,'左半屏只允许一个自由摇杆');
    for(const c of Controls)if(c.Group)check(Controls.some(root=>folder(root)&&root.Id===c.Group)&&
      Controls.filter(other=>other.Group===c.Group).length<=8,'功能夹不存在或超过 8 个成员');
    const {Opacity=1,Scale=1,ViewX=1,ViewY=1}=raw;
    const value={Version:2,Controls,Opacity:numeric(Opacity,.1,1),Scale:numeric(Scale,.5,2),ViewX:numeric(ViewX,.1,10),ViewY:numeric(ViewY,.1,10),
      BlockOutside:flag(raw.BlockOutside),Haptic:flag(raw.Haptic),PinchZoom:flag(raw.PinchZoom===undefined?true:raw.PinchZoom)};
    check(byteLength(value)<=262144,'单个方案超过 256 KiB');
    return value;
  }
  const empty=()=>scheme({Version:2,Controls:[]});
  function library(value) {
    check(value?.Version===1&&Array.isArray(value.Entries)&&value.Entries.length>0&&value.Entries.length<=32,'请保留 1–32 个方案');
    const names=new Set(),ids=new Set();
    const Entries=value.Entries.map(({Id,Name,Imported,Scheme})=>{
      check(typeof Id==='string'&&(Id==='local'||/^[0-9a-f]{32}$/i.test(Id))&&!ids.has(Id),'方案标识冲突');ids.add(Id);
      const title=name(Name);
      check(!names.has(title.toUpperCase()),'名称重复');names.add(title.toUpperCase());
      return {Id,Name:title,Imported:flag(Imported),Scheme:scheme(Scheme)};
    });
    check(ids.has(value.Selected),'当前方案不存在');
    const result={Version:1,Selected:value.Selected,Entries};
    check(byteLength(result)<=4194304,'方案库超过 4 MiB');
    return result;
  }
  const id=()=>Array.from(crypto.getRandomValues(new Uint8Array(16)),v=>v.toString(16).padStart(2,'0')).join('');
  const describe=c=>c.Title||c.Keys.map(k=>k.Label).join(stick(c)?'':'+')||kinds.get(c.Kind);
  return {library,empty,scheme,catalog,parse,parseSteps,kinds,folder,stick,id,describe,name,check};
})();
