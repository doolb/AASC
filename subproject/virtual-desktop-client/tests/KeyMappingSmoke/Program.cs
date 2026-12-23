using VirtualDesktopClient.Shared;

// 仅用于跨端回归。读取标准输入中的单个测试方案并经生产编解码器往返，不访问用户方案库。
if(args is ["--exchange"]){
    byte[] limited=new byte[MappingStore.MaxBytes+1];
    int length=Console.OpenStandardInput().ReadAtLeast(limited,limited.Length,false);
    Console.OpenStandardOutput().Write(MappingStore.Encode(MappingStore.Decode(limited.AsSpan(0,length))));
    return;
}

static void Check(bool value,string label){if(!value)throw new Exception(label);}
static void Reject(Action action,string label){try{action();}catch(ArgumentException){return;}catch(InvalidDataException){return;}throw new Exception(label);}
var events=new List<string>();var runtime=new MappingRuntime((key,down)=>events.Add(key.Label+(down?"+":"-")));
var single=new MappingControl("one","button",.25f,.5f,.12f,MappingKeys.Parse("A"));
var combo=new MappingControl("two","button",.75f,.5f,.12f,MappingKeys.Parse("CTRL+A"));
var scheme=new MappingScheme(1,[single,combo]);runtime.SetScheme(scheme);
Check(runtime.Down(1,.25f,.5f,1000,500),"单键命中失败");
Check(runtime.Down(2,.75f,.5f,1000,500),"组合键命中失败");
runtime.Up(1);Check(events.SequenceEqual(new[]{"A+","CTRL+"}),"共享按键提前释放");
runtime.Up(2);Check(events.SequenceEqual(new[]{"A+","CTRL+","A-","CTRL-"}),"组合键逆序释放失败");
events.Clear();
var stick=new MappingControl("stick","stick",.5f,.5f,.2f,MappingKeys.Parse("W+A+S+D"));runtime.SetScheme(new MappingScheme(1,[stick]));
Check(runtime.Down(3,.5f,.5f,1000,500),"摇杆命中失败");Check(events.Count==0,"摇杆死区不应按键");
runtime.Move(3,.56f,.38f,1000,500);runtime.Move(3,.44f,.62f,1000,500);runtime.Up(3);
Check(events.SequenceEqual(new[]{"W+","D+","D-","W-","A+","S+","S-","A-"}),"摇杆斜向切换或释放顺序错误");
events.Clear();runtime.SetScheme(scheme);Check(runtime.Down(4,.25f,.5f,500,1000),"横竖比例命中失败");runtime.ReleaseAll();
Check(events.SequenceEqual(new[]{"A+","A-"}),"取消未释放输入");
Check(!runtime.Down(5,float.NaN,.5f,1000,500),"非法触点被接受");
events.Clear();var arbiter=new KeyInputArbiter((key,down)=>events.Add(key+(down?"+":"-")));
arbiter.Set("physical",65,true);arbiter.Set("mapping",65,true);arbiter.Set("physical",65,false);
Check(events.SequenceEqual(new[]{"65+"}),"映射和实体键盘共用按键时提前释放");
arbiter.Set("mapping",65,false);Check(events.SequenceEqual(new[]{"65+","65-"}),"多来源最后释放失败");
events.Clear();arbiter.Set("physical",65,true);arbiter.Set("physical",65,true,true);arbiter.Set("physical",65,false);
Check(events.SequenceEqual(new[]{"65+","65+","65-"}),"实体键盘连发丢失");
Reject(()=>MappingKeys.Parse("CTRL+CTRL"),"重复组合被接受");
Reject(()=>MappingStore.Validate(new MappingScheme(1,[single with {X=2}])),"非法坐标被接受");
Reject(()=>MappingStore.Validate(new MappingScheme(1,[single,single])),"重复控件被接受");
string directory=Path.Combine(Path.GetTempPath(),"aasc-key-mapping-"+Guid.NewGuid().ToString("N"));Directory.CreateDirectory(directory);
try {
    string path=Path.Combine(directory,"mapping.json");MappingStore.Save(path,scheme);var loaded=MappingStore.Load(path);
    Check(loaded.Controls.Length==2 && loaded.Controls[1].Keys[0].Label=="CTRL","保存恢复错误");
    File.WriteAllText(path,"{\"Version\":1,\"Controls\":null}");Reject(()=>MappingStore.Load(path),"损坏方案被接受");
} finally {Directory.Delete(directory,true);}
Console.WriteLine("映射方案校验、保存恢复、组合键引用计数、摇杆斜向与取消释放通过");

// 使用可控单调时钟核对边沿顺序，测试无需等待真实计时器。
long now=0;
var moves=new List<(int,int)>();
runtime=new MappingRuntime((key,down)=>events.Add(key.Label+(down?"+":"-")),(x,y)=>moves.Add((x,y)),(kind,on)=>events.Add(kind+(on?"+":"-")),()=>now);
void Layout(params MappingControl[] controls){runtime.SetScheme(new(2,controls));events.Clear();moves.Clear();}
void Press(int id,float x=.25f,float y=.5f)=>Check(runtime.Down(id,x,y,1000,500),"未命中 "+id);
void AssertEvents(params string[] expected){
    Check(events.SequenceEqual(expected),"事件不符 "+string.Join(",",events));events.Clear();
}
var mouse=single with {Keys=MappingKeys.Parse("SHIFT+LMB+X1+X2")};
Layout(mouse,combo with {Keys=MappingKeys.Parse("LMB+RMB")});
Press(1);Press(2,.75f);runtime.Up(1);runtime.Up(2);
AssertEvents("SHIFT+","LMB+","X1+","X2+","RMB+","X2-","X1-","SHIFT-","RMB-","LMB-");
Layout(single with {Mode="toggle"});Press(1);runtime.Up(1);AssertEvents("A+");Press(2);runtime.Up(2);AssertEvents("A-");
Press(1);runtime.Up(1);runtime.ReleaseAll();AssertEvents("A+","A-");
Layout(single with {Mode="tap"});Press(1);runtime.Up(1);now=54;runtime.Advance();AssertEvents("A+");
now=55;runtime.Advance();AssertEvents("A-");Check(!runtime.HasTimers,"单击计时未退出");
var macro=single with {Kind="macro",Keys=[],Steps=MappingKeys.ParseSteps("CTRL+RMB@20/40;A@30/0;B@35/0")};
Layout(macro);Press(1);runtime.Up(1);now+=19;runtime.Advance();AssertEvents("CTRL+","RMB+");
now++;runtime.Advance();AssertEvents("RMB-","CTRL-");now+=39;runtime.Advance();AssertEvents();
now++;runtime.Advance();AssertEvents("A+");now+=30;runtime.Advance();AssertEvents("A-","B+");
runtime.ReleaseAll();now+=100;runtime.Advance();AssertEvents("B-");Check(!runtime.HasTimers,"宏取消后继续执行");
Press(1);runtime.Up(1);Press(2);runtime.Up(2);AssertEvents("CTRL+","RMB+","RMB-","CTRL-");
Check(!runtime.HasTimers,"重复触发未中止宏");
Layout(single with {Kind="wheel",Keys=[]});Press(1);runtime.Move(1,.25f,.48f,1000,500);AssertEvents();
runtime.Move(1,.25f,.45f,1000,500);runtime.Move(1,.25f,.45f,1000,500);AssertEvents("WHEELUP+");
runtime.Move(1,.25f,.51f,1000,500);runtime.Up(1);AssertEvents("WHEELDOWN+");
Layout(single with {Kind="view",Keys=[],SensitivityX=2,SensitivityY=.5f});
Press(1);runtime.Move(1,.26f,.54f,1000,500);runtime.Move(1,.7f,.5f,1000,500);runtime.Move(1,.25f,.5f,1000,500);
Check(moves.SequenceEqual(new[]{(20,10)}),"视角倍率或边界错误");
Layout(single with {Mode="drag",Keys=MappingKeys.Parse("MMB")});
Press(1);runtime.Move(1,.75f,.5f,1000,500);runtime.Up(1);Check(moves.Single()==(500,0),"拖动越界停止");AssertEvents("MMB+","MMB-");
// 图标在右半屏或跨过中线时仍只是提示。普通按键应当压在自由摇杆触发区上方。
Layout(stick with {Kind="freeStick",X=.8f});
Check(!runtime.Down(1,.8f,.5f,1000,500),"误把右侧自由摇杆图标当作热区");
Layout(single,stick with {Kind="freeStick",X=.25f});Press(1);runtime.Up(1);AssertEvents("A+","A-");
Layout(stick with {Kind="freeStick"});
Check(!runtime.Down(1,.5f,.5f,1000,500)&&!runtime.Down(1,.51f,.5f,1000,500),"自由摇杆越过中线抢占");
Check(runtime.Layout(1000,500,true).Single().Contains(500,250),"编辑时无法选中自由摇杆");
Check(!runtime.Down(1,.8f,.5f,1000,500),"自由摇杆抢占右半屏");Press(1,.1f);
Check(runtime.Down(2,.2f,.5f,1000,500),"第二指不能穿透到背景");
runtime.Move(2,.01f,.9f,1000,500);runtime.Up(2);
Check(events.Count==0&&runtime.Display(1000,500).Single().Area.X==100,"摇杆第二指改变了中心或方向");
runtime.Move(1,.2f,.4f,1000,500);
var liveStick=runtime.Display(1000,500).Single();
Check(liveStick.Thumb is {} thumb&&thumb.X>100&&thumb.Y<250&&
    Math.Sqrt(Math.Pow(thumb.X-100,2)+Math.Pow(thumb.Y-250,2))<69,"摇杆反馈应跟随并限制在圆盘内");
runtime.Up(1);AssertEvents("W+","D+","D-","W-");
Check(runtime.Display(1000,500).Single().Thumb==null&&runtime.Display(1000,500).Single().Area.X==500,"抬起未恢复盘心");
Layout(single with {Kind="right",Keys=[]},combo with {Keys=MappingKeys.Parse("LMB")});
Press(1);Press(2,.75f);runtime.Up(1);runtime.Up(2);AssertEvents("RMB+","RMB-");
Layout(single with {Kind="zoom",Keys=[]});Press(1);Press(2);runtime.Up(1);runtime.ReleaseAll();AssertEvents("zoom+","zoom-");
Layout(single with {Kind="show",Keys=[]},combo with {Mode="toggle"});
Press(1,.75f);runtime.Up(1);Press(2);AssertEvents("CTRL+","A+","A-","CTRL-");
Check(!runtime.Down(3,.75f,.5f,1000,500),"隐藏后仍命中");
Press(4);Press(5,.75f);runtime.ReleaseAll();AssertEvents("CTRL+","A+","A-","CTRL-");
foreach(string kind in new[]{"list","radial"}){
    Layout(single with {Kind=kind,Keys=[]},combo with {Group=single.Id});
    Check(runtime.Layout(1000,500).Count()==1,"折叠成员可见");Press(1);runtime.Up(1);
    var member=runtime.Layout(1000,500).Last();Press(2,member.X/1000,member.Y/500);runtime.Up(2);
    AssertEvents("CTRL+","A+","A-","CTRL-");
    Check(runtime.Layout(1000,500,true).Last().X==750,"移出原位丢失");
}
runtime.SetScheme(new MappingScheme(2,[single]){Scale=2,BlockOutside=true});
Press(1,.35f);Press(2,.95f);runtime.ReleaseAll();AssertEvents("A+","A-");
Reject(()=>MappingKeys.ParseSteps("A@5/0"),"过短宏被接受");
Reject(()=>MappingKeys.ParseSteps("A@30"),"缺少释放间隔被接受");
Reject(()=>MappingStore.Validate(new(2,[macro with {Steps=MappingKeys.ParseSteps("A@5000/5000;B@5000/5000;C@5000/5000;D@16/0")}])), "宏总时长超限");
Reject(()=>MappingStore.Validate(new(2,[single with {Keys=[new MappingKey("A",66,30)]}])), "伪造键码");
Reject(()=>MappingStore.Validate(new(2,[single with {Group="orphan"}])), "功能夹引用无效");
Reject(()=>MappingStore.Validate(new(2,[single with {SensitivityY=float.NaN}])), "非法倍率");
Reject(()=>MappingStore.Decode(new byte[MappingStore.MaxBytes+1]),"超长方案");
var folder=Directory.CreateTempSubdirectory("vd-mapping-");
try {
    string legacy=Path.Combine(folder.FullName,"key-mapping.json"),path=Path.Combine(folder.FullName,"mapping-library.json");
    MappingStore.Save(legacy,scheme);byte[] before=File.ReadAllBytes(legacy);
    var lib=MappingLibrary.Load(path);
    Check(lib.Current.Scheme.Version==1,"单方案迁移失败");
    var v2=new MappingScheme(2,[macro,combo]){Opacity=.8f,ViewX=2,BlockOutside=true};
    lib=lib.Add("外部",MappingStore.Decode(MappingStore.Encode(v2)),true);
    Check(lib.Current.Name=="默认方案"&&lib.Find("外",true).Count()==1&&!lib.Find("无",null).Any(),"导入后自动应用或分类错误");
    // Android 与 WPF 编辑前只建立候选库。放弃它时，被编辑的导入项、原选择和旧文件都应保持原状。
    var external=lib.Find("",true).Single();
    var draft=lib.Select(external.Id).Edit(MappingScheme.Empty());
    var added=lib.Add("草稿",MappingScheme.Empty()).Edit(v2);
    Check(draft.Current.Scheme.Controls.Length==0&&added.Current.Scheme.Controls.Length==2,"编辑候选错误");
    Check(lib.Selected=="local"&&lib.Entries.Length==2&&external.Scheme.Controls.Length==2&&!File.Exists(path)
        &&before.SequenceEqual(File.ReadAllBytes(legacy)),"取消候选污染方案库或旧文件");
    lib=lib.Select(external.Id);lib=lib.Add("我的副本",lib.Current.Scheme).Edit(MappingScheme.Empty());
    lib=lib.Rename(lib.Selected,"编辑后");lib.Save(path);
    var restored=MappingLibrary.Load(path);
    Check(restored.Current.Name=="编辑后"&&restored.Current.Scheme.Controls.Length==0,"复制编辑持久化失败");
    var old=restored.Find("",true).Single().Scheme;
    Check(old.Controls[0].Steps.Length==3&&old.ViewX==2&&old.BlockOutside,"原方案被覆盖或属性丢失");
    byte[] saved=File.ReadAllBytes(path);
    Reject(()=>restored.Add("编辑后",scheme).Save(path),"同名覆盖被接受");
    Reject(()=>restored.Add("损坏",MappingStore.Decode("{"u8)).Save(path),"非法 JSON 被接受");
    Check(saved.SequenceEqual(File.ReadAllBytes(path))&&before.SequenceEqual(File.ReadAllBytes(legacy)),"失败覆盖或删除老方案");
    var withoutLocal=restored.Delete("local");
    Check(withoutLocal.CanKeepEnabled(restored)&&withoutLocal.Selected==restored.Selected,"删除未选中的条目不应停用当前方案");
    var onlyImported=withoutLocal.Delete(withoutLocal.Selected);
    Check(onlyImported.Current.Imported&&!onlyImported.CanKeepEnabled(withoutLocal),"删当前项后不能自动接管导入项");
    Check(restored.Select(external.Id).CanKeepEnabled(restored)&&restored.Rename(restored.Selected,"改名").CanKeepEnabled(restored)
        &&restored.Add("新建",v2).CanKeepEnabled(restored)&&restored.Edit(v2).CanKeepEnabled(restored),"正常选择与编辑被当作删除");
    onlyImported.Save(path);
    Check(MappingLibrary.Load(path).Current.Id==external.Id&&!MappingLibrary.Load(path).CanKeepEnabled(restored),"重读后丢失删除状态");
    restored=restored.Delete(restored.Selected);Check(restored.Current.Name=="默认方案"&&!restored.CanKeepEnabled(lib),"删除后当前项无效");
    Reject(()=>MappingLibrary.Initial(scheme).Delete("local"),"错误删除最后方案");
} finally {folder.Delete(true);}
Console.WriteLine("映射 v2 组合鼠标、滚轮、视角、拖动、自由摇杆、宏、辅助键、功能夹与方案库迁移隔离通过");

// 协议差异只在最后一步处理。测试电脑键盘与独立的组合来源、实体/虚拟手柄归并和桌面切换。
Check(KeyboardShortcut.Parse(KeyboardShortcut.Defaults).Length==9,"快捷键默认集合");
foreach(var row in KeyboardShortcut.Rows)foreach(var label in row.Split(' '))Check(MappingKeys.Parse(label).Single().ScanCode!=0,"电脑键盘缺少 "+label);
foreach(var invalid in new[]{"","复制=CTRL+C;复制=F1","示例=A+A","示例=RMB","示例=A+B+C+D+E"})Reject(()=>KeyboardShortcut.Parse(invalid),"接受损坏的快捷键");
var composer=new KeyboardComposer((_,key,pressed)=>events.Add(key.Label+(pressed?"+":"-")),()=>true);
events.Clear();
foreach(var k in MappingKeys.Parse("CTRL+ALT+A"))composer.Toggle(k);
await composer.CommitAsync();
Check(events.SequenceEqual(["CTRL+","ALT+","A+","A-","ALT-","CTRL-"])&&composer.Pending=="","组合发送时序错误");
events.Clear();
var interrupted=composer.PulseAsync(MappingKeys.Parse("WIN+TAB"));
composer.Cancel();await interrupted;Check(events.SequenceEqual(["WIN+","TAB+","TAB-","WIN-"]),"中途取消组合重复抬起");
var padEvents=new List<PadSample>();
var desktopMoves=new List<(int X,int Y,int Wheel)>();
var router=new GamepadRouter(padEvents.Add,(key,pressed)=>events.Add(key.Label+(pressed?"+":"-")),(x,y,z)=>desktopMoves.Add((x,y,z)));
PadSample hardware=new(4096,100,300,1300,500,220,15);
router.Physical(hardware);router.Physical(hardware);router.Virtual(new(8192,0,30000,0,0,130,221));
Check(padEvents.Count==2&&padEvents.Last()==new PadSample(12288,0,30000,1300,500,220,221),"实体和虚拟手柄合并错误");
router.Virtual(default);Check(padEvents.Last()==hardware,"松开虚拟操作应恢复实体按住状态");
router.SetMode(true);Check(padEvents.Last()==default,"桌面切换前未回中");
int padCount=padEvents.Count;events.Clear();
router.Physical(new(4097,32767,0,0,-32768,0,0));
router.Virtual(new(4096,0,0,0,0,0,0));
for(int i=0;i<10;i++)router.Advance(25);
router.Physical(default);
Check(events.SequenceEqual(["UP+","LMB+","UP-"])&&!router.Moving&&padCount==padEvents.Count,"桌面映射来源和退出");
router.Reset();
Check(events.Last()=="LMB-"&&desktopMoves.Sum(m=>m.X)>220&&desktopMoves.Sum(m=>m.Wheel)==-30,"摇杆鼠标位移和滚轮");
Console.WriteLine("电脑键盘、快捷键验证、组合中断、实体与虚拟手柄合并以及桌面方向和滚轮通过");
events.Clear();
var mergedKeys=new KeyInputArbiter((code,down)=>events.Add(code+(down?"+":"-")),virtualKeys:true);
mergedKeys.Set("physical",162,true);mergedKeys.Set("map",17,true);mergedKeys.Set("physical",163,true);
mergedKeys.Set("physical",162,false);mergedKeys.Set("map",17,false);mergedKeys.Set("physical",163,false);
Check(events.SequenceEqual(["162+","163+","162-","163-"]),"通用 CTRL 与左 CTRL 同槽，右 CTRL 独立");
var tools=new SessionTools();
Check(tools.Place(100,200)==(100,72),"首次布局");
tools=tools.Snap(-20,180,100,240);
Check(tools.Place(240,100)==(0,75)&&tools.Place(-90,0)==(0,0),"吸边后旋转与极小视口");
Check(tools.Snap(400,900,260,300).Place(260,300)==(260,300),"按钮越界");
Check(tools.Show(true,false)&&!tools.Show(true,true)&&!(tools with {Visibility=1}).Show(true,false)&&
    (tools with {Visibility=1}).Show(false,false)&&!(tools with {Visibility=2}).Show(false,false),"浮动入口与映射编辑");
Check(new SessionTools(Height:double.NaN,Visibility:20).Validated()==new SessionTools(),"无效偏好回退");
Console.WriteLine("会话浮动入口、吸边、旋转、隐藏和配置回退通过");
var pointerMotion=new PointerMotion();
for(int i=0;i<3;i++)Check(pointerMotion.Delta(1,-1,25)==(0,0),"低速移动小数丢失");
Check(pointerMotion.Delta(1,-1,25)==(1,-1),"小数余量累积");
pointerMotion.Delta(.9,.9,100);pointerMotion.Reset();
Check(pointerMotion.Delta(.2,.2,100)==(0,0)&&pointerMotion.Delta(double.NaN,1,100)==(0,0),"残留手势与非数字");
Check(pointerMotion.Delta(1e9,-1e9,300)==(4096,-4096)&&PointerMotion.Speed(-1)==100,"速度和上限");
Check(pointerMotion.Advance(60,-60,200,200,200)==(1,0)&&pointerMotion.Advance(-60,60,100,0,0)==(1,0),"仿真指针边界");
pointerMotion.Reset(true);
Check(pointerMotion.Advance(2,4,200,40,80)==(.6,.6),"仿真缩放位置");
var gesture=new PadGesture();
int turnId=gesture.Begin(40,40,2);
Check(gesture.Single(42,42).Kind==PadResult.None&&gesture.Finish()==PadResult.Tap,"轻点");
Check(gesture.Hold(turnId)==PadResult.None&&gesture.Finish()==PadResult.None,"结束后定时器失效");
turnId=gesture.Begin(12,25,1);
Check(gesture.Hold(turnId)==PadResult.StartDrag&&gesture.Hold(turnId)==PadResult.None,"仅长按一次");
Check(gesture.Single(16,30)==(PadResult.Point,4,5)&&gesture.Second(120,90)==PadResult.EndDrag,"第二指抬起拖动键");
Check(gesture.Pair(152,91,true)==(PadResult.Scroll,30)&&gesture.Pair(136,160,true)==(PadResult.Scroll,-15),"双指滚动锁定");
Check(gesture.Single(100,10).Kind==PadResult.None&&gesture.Finish()==PadResult.None,"双指结束防误点");
turnId=gesture.Begin(10,10,1);
gesture.Second(80,100);Check(gesture.Pair(82,150,true)==(PadResult.Zoom,1.5)&&
    gesture.Pair(140,160,true)==(PadResult.Zoom,1.6),"双指缩放锁定");
gesture.Cancel();gesture.Begin(10,10,1);
Check(gesture.Hold(turnId)==PadResult.None&&gesture.Single(20,30)==(PadResult.Point,10,20)&&
    gesture.Hold(gesture.Generation)==PadResult.None&&gesture.Finish()==PadResult.None,"滑动不触发迟到长按");
Console.WriteLine("相对灵敏度、仿真指针、长按、双指竞争和取消通过");
