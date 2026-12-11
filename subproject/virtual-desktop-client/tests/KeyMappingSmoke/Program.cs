using VirtualDesktopClient.Shared;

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
