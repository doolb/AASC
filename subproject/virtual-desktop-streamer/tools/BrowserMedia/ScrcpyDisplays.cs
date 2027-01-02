using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using VirtualDesktopClient.Native;

namespace Aasc.Streamer.BrowserMedia;

internal sealed record CaptureDisplay(int DisplayId,NativeScreen Screen,bool Keyboard,bool HidKeyboard,string Route)
{
    internal string Id=>Screen.Id;
    internal bool SameRoute(CaptureDisplay? other)=>other!=null && Id==other.Id && Route==other.Route &&
        DisplayId==other.DisplayId && other.Screen.Available;
    internal bool SameGeometry(CaptureDisplay other)=>Screen.Width==other.Screen.Width &&
        Screen.Height==other.Screen.Height && Screen.Rotation==other.Screen.Rotation;
}

internal sealed record ScrcpyDisplays(int Api,string Revision,CaptureDisplay[] Displays)
{
    private static readonly TimeSpan RegexBudget=TimeSpan.FromMilliseconds(250);
    private static Match Match(string text,string pattern)=>Regex.Match(text,pattern,RegexOptions.CultureInvariant,RegexBudget);
    private static int Number(string text,string pattern,int fallback=-1)
    {
        var m=Match(text,pattern);
        return m.Success && int.TryParse(m.Groups[1].Value,out var n)?n:fallback;
    }
    private static string Digest(string value)=>Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(value)))[..24];
    private sealed record Logical(int Id,int Stack,string Name,int Width,int Height,int Rotation,
        bool On,bool HasContent,bool External,string Device);
    private static Logical? ParseLogical(int id,string section)
    {
        string info=Match(section,@"(?m)^\s*mOverrideDisplayInfo=(DisplayInfo\{[^\r\n]+)").Groups[1].Value;
        if(info.Length==0)info=Match(section,@"(?m)^\s*mBaseDisplayInfo=(DisplayInfo\{[^\r\n]+)").Groups[1].Value;
        var size=Match(info,@"\breal\s+(\d+)\s*x\s*(\d+)");
        if(!size.Success || !int.TryParse(size.Groups[1].Value,out int w) || !int.TryParse(size.Groups[2].Value,out int h)
            || w is <1 or >16384 || h is <1 or >16384)return null;
        string name=Match(section,@"(?m)^\s*mPrimaryDisplayDevice=([^\r\n]+)").Groups[1].Value.Trim();
        var device=Match(info,"uniqueId\\s+\"([^\"]+)\"").Groups[1].Value;
        int rotation=Number(info,@"\brotation\s+(\d+)");
        bool enabled=!info.Contains("state OFF",StringComparison.OrdinalIgnoreCase) &&
            !section.Contains("mIsEnabled=false",StringComparison.Ordinal);
        return new(id,Number(section,@"\bmLayerStack=(\d+)"),name,w,h,rotation,enabled,
            section.Contains("mHasContent=true",StringComparison.Ordinal),
            Match(info,@"\btype (HDMI|EXTERNAL)\b").Success || name.Contains("HDMI",StringComparison.OrdinalIgnoreCase),
            device);
    }

    internal static ScrcpyDisplays Parse(string dump,string desktop,string input,int api,bool uhid,PhonePolicy target)
    {
        // Samsung 把 HDMI 接口和其显示的桌面分作两个逻辑显示。只按同一份快照的图层栈归并。
        var physical=new Dictionary<string,int>(StringComparer.Ordinal);
        string? device=null;
        foreach(string line in dump.Split('\n',StringSplitOptions.TrimEntries))
        {
            if(line.StartsWith("DisplayDeviceInfo{",StringComparison.Ordinal))
                device=Match(line,"DisplayDeviceInfo\\{\"([^\"]+)\"").Groups[1].Value;
            if(device is not {Length:>0} || !line.StartsWith("mCurrentLayerStack=",StringComparison.Ordinal))continue;
            if(!physical.TryAdd(device,Number(line,@"mCurrentLayerStack=(\d+)")))physical[device]=-1;
            device=null;
        }
        var logical=new Dictionary<int,Logical>();
        var starts=Regex.Matches(dump,@"(?m)^\s*mDisplayId=(\d+)\s*$",RegexOptions.CultureInvariant,RegexBudget);
        for(int i=0;i<starts.Count;i++)
        {
            int end=i+1<starts.Count?starts[i+1].Index:dump.Length;
            if(!int.TryParse(starts[i].Groups[1].Value,out int id))continue;
            var display=ParseLogical(id,dump[starts[i].Index..end]);
            if(display!=null && !logical.TryAdd(id,display))throw new NativeFailure("topology");
        }
        if(logical.Count==0 || logical.Count>32)throw new NativeFailure("topology");
        int dex=Number(desktop,@"\bmDesktopDisplayId=(\d+)");
        int hdmi=Number(desktop,@"\bmConnectedDisplay=DisplayInfo\(id=(\d+)");
        int focus=Number(input,@"(?:mTopFocusedDisplayId|mFocusedDisplayId|FocusedDisplayId|Focused display id)[=: ]+(\d+)");
        if(focus<0)
        {
            string focused=Match(input,@"vdGlobalFocus=Window\{([a-fA-F0-9]+)").Groups[1].Value;
            if(focused.Length>0)
            {
                var matches=new HashSet<int>();
                int candidate=-1;
                foreach(string line in input.Split('\n',StringSplitOptions.TrimEntries))
                {
                    if(line.StartsWith("Display: mDisplayId=",StringComparison.Ordinal))
                        candidate=Number(line,@"mDisplayId=(\d+)");
                    if(candidate>=0 && Match(line,@"^mCurrentFocus=Window\{([a-fA-F0-9]+)").Groups[1].Value==focused)
                        matches.Add(candidate);
                }
                if(matches.Count==1)focus=matches.Single();
            }
        }
        var viewport=Match(input,@"ViewportExternal:\s*Viewport:\s*displayId=(\d+)[^\r\n]*?logicalFrame=\[0,\s*0,\s*(\d+),\s*(\d+)\]");
        var mirrored=new HashSet<int>();
        bool dexOnHdmi=false;
        if(dex>0 && hdmi>0 && dex!=hdmi && logical.TryGetValue(dex,out var source) &&
           logical.TryGetValue(hdmi,out var output) && output.External && !output.HasContent && source.HasContent &&
           source.Stack>=0 && physical.TryGetValue(output.Name,out int current) && current==source.Stack)
        {
            mirrored.Add(hdmi);
            dexOnHdmi=true;
        }
        var items=new List<CaptureDisplay>();
        var revision=new StringBuilder().Append(api).Append('|').Append(dex).Append('|').Append(hdmi);
        foreach(var d in logical.Values.OrderBy(x=>x.Id))
        {
            int routed=physical.GetValueOrDefault(d.Name,-1);
            revision.Append('|').Append(d.Id).Append(',').Append(d.Stack).Append(',').Append(routed).Append(',')
                .Append(d.Device).Append(',').Append(d.Width).Append(',').Append(d.Height).Append(',').Append(d.Rotation)
                .Append(',').Append(d.HasContent).Append(',').Append(d.On);
            if(mirrored.Contains(d.Id))continue;
            string role=d.Id==0?"phone":d.Id==dex?"dex":"external";
            if(!target.Screens!.Contains(role) || (role=="external" && !d.External))continue;
            bool dexScreen=role=="dex";
            bool hasViewport=viewport.Success && viewport.Groups[1].Value==d.Id.ToString() &&
                viewport.Groups[2].Value==d.Width.ToString() && viewport.Groups[3].Value==d.Height.ToString();
            bool available=d.On && (d.Id==0 || d.HasContent) &&
                (d.Id==0 || routed<0 || routed==d.Stack);
            bool usable=available && d.Rotation is >=0 and <=3;
            bool sdk=target.Sdk && usable && (d.Id==0 || api>=29);
            var modes=new List<string>{"view"};
            if(sdk)modes.Add("sdk");
            if(target.Mouse && uhid && usable && ((dexScreen && dexOnHdmi && hasViewport) ||
                (logical.Count==1 && d.Id==0) || (api>=35 && !string.IsNullOrEmpty(d.Device))))modes.Add("uhid");
            if(target.DexMouse && dexScreen && dexOnHdmi && hasViewport && usable &&
                api==28 && d.Rotation==0)modes.Add("dex");
            bool keyboard=sdk && target.Keyboard && (focus==d.Id || (logical.Count==1 && d.Id==0 && focus<0));
            // 本机 API 28 的 DeX 能枚举普通 UHID 键盘，实测应用未收到按键。禁止依赖这个枚举作兜底。
            bool hidKeyboard=target.UhidKeyboard && !(api==28 && dexScreen) && modes.Contains("uhid") && focus==d.Id;
            if(hidKeyboard)modes.Add("uhid-keyboard");
            if(api==28 && target.DexKeyboard && dexScreen && dexOnHdmi &&
                hasViewport && focus==d.Id && usable && d.Rotation==0)
            {
                if(modes.Contains("uhid"))modes.Add("uhid-dex");
                if(modes.Contains("dex"))modes.Add("dex-keys");
            }
            string name=role switch{"phone"=>"手机内屏","dex"=>dexOnHdmi?"DeX 桌面 · HDMI":"DeX 桌面",_=>"外接屏 "+(items.Count+1)};
            string detail=!available?"未显示独立内容或已关闭":dexScreen && !hasViewport?"外接输入视口未确认":
                dexScreen && dexOnHdmi?"HDMI 输出 · "+(api<29?"系统鼠标须校准":"独立桌面"):
                keyboard?"可用键盘":"键盘已锁定";
            string screenId=Digest($"{target.Id}|{d.Id}|{role}|{d.Device}");
            // 物理路由与视频方向分开。另一块屏的休眠不应改变当前屏的路由。
            string route=Digest($"{screenId}|{d.Stack}|{routed}|"+(dexScreen?
                $"{dexOnHdmi}|{hdmi}|{logical.GetValueOrDefault(hdmi)?.Device}":""));
            items.Add(new(d.Id,new(screenId,name,role,d.Width,d.Height,d.Rotation,available,modes.ToArray(),detail),keyboard,hidKeyboard,route));
        }
        if(items.Count==0)throw new NativeFailure("screen");
        return new(api,Digest(revision.ToString()),items.ToArray());
    }

    internal CaptureDisplay Find(string? screen,string? mode)
    {
        var match=Displays.SingleOrDefault(x=>x.Id==screen)??throw new NativeFailure("topology");
        if(!match.Screen.Available)throw new NativeFailure("screen");
        if(!match.Screen.Modes.Contains(mode))throw new NativeFailure("unsupported");
        return match;
    }
}
