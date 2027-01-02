using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Text.Json;
using System.Security.Cryptography.X509Certificates;
using System.Windows;
using System.Windows.Input;
using System.Runtime.InteropServices;
using VirtualDesktopClient;
using System.Windows.Media;
using VirtualDesktopClient.Media;
using VirtualDesktopClient.Sessions;
using VirtualDesktopClient.Shared;

internal static partial class FusionSmoke
{
    // 仅在临时 Windows 交互桌面运行。表格覆盖接收窗口，消除同屏递归带来的不稳定负载。
    private sealed class Sheet : FrameworkElement
    {
        internal int Row;
        private readonly Typeface face = new("Segoe UI");
        protected override void OnRender(DrawingContext dc)
        {
            dc.DrawRectangle(Brushes.White, null, new Rect(RenderSize));
            double dpi = VisualTreeHelper.GetDpi(this).PixelsPerDip;
            void Text(string value, double x, double y, Brush color) =>
                dc.DrawText(new FormattedText(value, CultureInfo.InvariantCulture, FlowDirection.LeftToRight, face, 15, color, dpi), new Point(x,y));
            dc.DrawRectangle(Brushes.MidnightBlue, null, new Rect(0,0,ActualWidth,48));
            Text("AASC    /    Office transfer test      ·      Scroll, settle and refresh",20,14,Brushes.White);
            for (int line=0; 48 + line*28 < ActualHeight; line++)
            {
                int index = Row + line, y = 48 + line*28;
                if(index%2==1)dc.DrawRectangle(Brushes.AliceBlue,null,new Rect(0,y,ActualWidth,28));
                Text($"Item {index+1:000}",20,y+4,Brushes.MidnightBlue);
                for (int col=0; col<7; col++)
                {
                    int units = (index*37 + col*73)%119;
                    Text($"{units * 7.15m,8:F2}", 135+col*107,y+4,Brushes.DarkSlateGray);
                }
                dc.DrawRectangle(Brushes.Teal,null,new Rect(898,y+7,24+index*41%261,12));
            }
        }
    }

    [DllImport("user32.dll")] private static extern bool GetCursorPos(out System.Drawing.Point point);
    [DllImport("user32.dll")] private static extern short GetAsyncKeyState(int code);
    [DllImport("user32.dll")] private static extern bool SetCursorPos(int x,int y);
    [DllImport("user32.dll")] private static extern nint WindowFromPoint(System.Drawing.Point point);
    // 实验目录由本轮生成，只允许网关证书中的保留名称和预检专用端口，禁用中转。
    private static PublicOfficeOptions ReadPublicOffice(string directory)
    {
        using var doc=JsonDocument.Parse(File.ReadAllBytes(Path.Combine(directory,"office-client.json")));
        string Field(string key)=>doc.RootElement.GetProperty(key).GetString()!;
        var cert=X509CertificateLoader.LoadPkcs12FromFile(Path.Combine(directory,"allowed.pfx"),
            File.ReadAllText(Path.Combine(directory,"password")).Trim(),RelayDirectoryClient.TlsKeyStorageFlags);
        return new PublicOfficeOptions(new Uri("wss://gateway.invalid:39962/original"),Field("gatewayPin"),cert,
            new Uri(Field("relay")),Field("pin"),Field("host"),Field("stun"),false,"isolated");
    }
    // 只适用于同机 Windows 的隔离验收。清单中可能包含当前用户的应用，只匹配本次
    // 新建窗口的随机标题，不输出其他标题，不激活其他程序，不把窗口句柄发给宿主。
    private static async Task CheckWindowsOfficeAsync(PluginRemoteSession session, Window page, NativePlayback player)
    {
        Check(ClientUi.Capability(session.Capabilities, "windowSwitch"), "办公会话允许窗口切换");
        string title = "VD-QA-" + Guid.NewGuid().ToString("N");
        Window target = new()
        {
            Title = title, WindowState = WindowState.Minimized, ShowActivated = false,
            Width = 400, Height = 300, Background = new SolidColorBrush(Color.FromRgb(18, 164, 68))
        };
        async Task<JsonElement> Request(string type, string? selected = null)
        {
            string id = "wf-" + Guid.NewGuid().ToString("N");
            TaskCompletionSource<JsonElement> response = new(TaskCreationOptions.RunContinuationsAsynchronously);
            void Observe(JsonElement reply)
            {
                if (reply.TryGetProperty("id",out JsonElement value) && value.GetString() == id)
                    response.TrySetResult(reply.Clone());
            }
            session.Message += Observe;
            try
            {
                await session.SendAsync(new { type, id, target = selected });
                JsonElement result = await response.Task.WaitAsync(TimeSpan.FromSeconds(8));
                if (result.GetProperty("type").GetString() == "operation.error")
                    throw new InvalidOperationException("窗口操作失败 " + result.GetProperty("error").GetString());
                return result;
            }
            finally { session.Message -= Observe; }
        }
        try
        {
            target.Show();
            await Task.Delay(550);
            JsonElement list = await Request("window.list");
            string selection = list.GetProperty("windows").EnumerateArray()
                .Single(item => item.GetProperty("title").GetString() == title).GetProperty("id").GetString()!;
            Check(IsIconic(Handle(target)), "宿主列出真实最小化目标");
            page.Topmost = false;
            long before = player.DecodedCount;
            JsonElement reply = await Request("window.activate", selection);
            Check(reply.GetProperty("maximized").GetBoolean() && GetForegroundWindow() == Handle(target)
                && target.WindowState == WindowState.Maximized, "Windows 办公连接还原并最大化目标");
            OfficeCanvas canvas = ReadField<OfficeCanvas>(player, "canvas");
            bool Updated()
            {
                int pos = (canvas.Width / 3 + canvas.Width * (canvas.Height / 3)) * 4;
                byte[] data = canvas.Pixels;
                return player.DecodedCount > before && pos + 3 < data.Length &&
                    data[pos+1] > data[pos]+50 && data[pos+1] > data[pos+2]+80;
            }
            await Until(Updated, "同一办公画布呈现 Windows 目标窗口颜色", 8500);
            await CheckVisibleWindowsAsync(Request, player, canvas, Handle(target));
            Check((await Request("window.release")).GetProperty("type").GetString() == "window.released",
                "当前办公会话释放清单");
        }
        finally
        {
            target.Close();
            page.Topmost = true;
            await NativeVideoWindow.BringFusionPlayerForwardAsync(page);
        }
    }

    private static async Task TestOfficeAsync(string credentialPath,PublicOfficeOptions? options=null)
    {
        // 只连统一宿主预检端口或本轮独立目录。不得使用用户的账号、插件令牌和公网身份。
        await using var current = new PluginRemoteSession(options);
        using var surface = new D3D11VideoHost();
        var sink = new Window { Width=420, Height=275, Content=surface, ShowInTaskbar=false };
        var sheet = new Sheet();
        var page = new Window { WindowStyle=WindowStyle.None, WindowState=WindowState.Maximized, ResizeMode=ResizeMode.NoResize,
            ShowInTaskbar=false, Content=sheet, Topmost=true, Title="AASC Office test" };
        Exception? failed = null;
        int wheels = 0, moves = 0, clicks = 0;
        long audioBytes = 0;
        bool pointerTest=Environment.GetEnvironmentVariable("VD_ISOLATED_POINTER_TEST")=="1";
        page.PreviewMouseLeftButtonDown += (_,e) => { e.Handled=true; clicks++; };
        System.Drawing.Point? restore = null, last = null;
        page.PreviewMouseWheel += (_,e) => { e.Handled=true; wheels++; };
        current.Failed = e=>Interlocked.CompareExchange(ref failed,e,null);
        try
        {
            sink.Show();
            page.Show();
            await NativeVideoWindow.BringFusionPlayerForwardAsync(page);
            await current.ConnectAsync("127.0.0.1",39960,options==null?File.ReadAllText(credentialPath).Trim():"");
            if(options!=null)
            {
                Check(current.IsPublicOffice && current.ActiveRoute.Contains("QUIC") && !current.ActiveRoute.Contains("TURN") &&
                    current.ControlPath=="QUIC", "办公连接使用实际 UDP 路径 " + current.ActiveRoute);
                current.Audio=bytes=>Interlocked.Add(ref audioBytes,bytes.Length);
            }
            Check(ClientUi.Capability(current.Capabilities,"office") && ClientUi.CanInput(current.Capabilities), "真实测试端具备办公和输入权限");
            Check(surface.VideoHandle != 0,"办公显示窗口就绪");
            foreach (string tier in new[]{"balanced","economy","lossless"})
            {
                sheet.Row=0;
                sheet.InvalidateVisual();
                await Task.Delay(400);
                Guid id=Guid.NewGuid();
                current.SelectOffice(id,tier);
                int accepted=0, sent=0, resets=0, blocked=0;
                // 第一轮延迟确认并要求全量刷新，检查宿主不会积压第二轮，也不接受错流确认。
                async Task Confirm(object value)
                {
                    JsonElement msg=JsonSerializer.SerializeToElement(value);
                    if (Interlocked.Increment(ref accepted)==1)
                    {
                        string? sequence=msg.GetProperty("data").GetString();
                        int before=Volatile.Read(ref sent);
                        await current.SendAsync(new {type="office.ack",id=Guid.NewGuid().ToString("N"),data=sequence});
                        await Task.Delay(250);
                        if (before==Volatile.Read(ref sent)) Interlocked.Exchange(ref blocked,1);
                        await current.SendAsync(new {type="office.sync",id=id.ToString("N"),data=sequence});
                        return;
                    }
                    await current.SendAsync(value);
                }
                using var player=new NativePlayback(surface.VideoHandle,id,tier,Confirm,current.OfficeMode);
                player.Failed = e=>Interlocked.CompareExchange(ref failed,e,null);
                current.ExtraBinary=(kind,payload)=>{
                    if(kind!=OfficeWire.Kind)return Task.CompletedTask;
                    var part=OfficeWire.Unpack(payload.ToArray());
                    if(part.Stream==id && part.Number==0) {
                        Interlocked.Increment(ref sent);
                        if(part.Reset)Interlocked.Increment(ref resets);
                    }
                    return player.FeedOfficeAsync(payload);
                };
                try
                {
                    var clock=Stopwatch.StartNew();
                    long initialAudio=Interlocked.Read(ref audioBytes);
                    await current.StartMediaAsync("office",audio:options!=null);
                    await Until(()=>player.DecodedCount>0||failed!=null,"首屏 "+tier,15000);
                    if(failed!=null)throw failed;
                    long first=clock.ElapsedMilliseconds;
                    if (current.SupportsOfficeRfx)
                        Check(player.OfficeSampling == (tier == "lossless" ? "Clear+RFX 无损" : "Clear+RFX"), "按连接协商实际解码 " + tier);
                    else if (current.SupportsOfficeYuv)
                        Check(player.OfficeSampling == OfficeYuv.Sampling(OfficeYuv.ForTier(tier)), "按连接协商实际解码 " + tier);
                    await Until(()=>Volatile.Read(ref accepted)>=2,"按请求重建 "+tier,10000);
                    Check(blocked==1 && resets==2,"确认背压和全屏覆盖 "+tier);
                    await Task.Delay(1550);
                    long start=player.OfficeBytes;
                    await Task.Delay(1400);
                    long idle=player.OfficeBytes-start;
                    // 静止的鼠标未必触发 WPF 的 MouseEnter。必须检查系统实际命中的窗口，
                    // 指针或前台不归本表格时继续测量流量，禁止发送输入给其他应用。
                    if(pointerTest&&GetCursorPos(out var startPoint))
                    {
                        int centerX=player.Width/2, centerY=player.Height/2;
                        // 每档选择与当前位置不同、确实属于本窗口的表格点。目标上出现浮窗时换点。
                        var target=new[]{54,-54,113,-113}.Select(d=>new System.Drawing.Point(centerX+d,centerY))
                            .FirstOrDefault(pt=>Math.Abs(pt.X-startPoint.X)>20 && WindowFromPoint(pt)==Handle(page));
                        bool untouched=!last.HasValue || last.Value==startPoint;
                        if(!target.IsEmpty && untouched)
                        {
                            restore??=startPoint;
                            await current.SendAsync(new {type="input.send",kind="MouseMove",
                                x=target.X/(player.Width-1f),y=target.Y/(player.Height-1f)});
                            await Until(()=>GetCursorPos(out var pt) && Math.Abs(pt.X-target.X)<=2 &&
                                Math.Abs(pt.Y-target.Y)<=2 && WindowFromPoint(pt)==Handle(page),"真实指针命中表格 "+tier,2500);
                            moves++;
                            if(GetCursorPos(out var reached))last=reached;
                            // 真实远端点击只作用于专用表格，系统弹窗、拖动和用户移动均取消操作。
                            if(new[]{1,2,4,16,17,18,91,92}.All(k=>GetAsyncKeyState(k)>=0) &&
                                GetCursorPos(out var at) && at==last && WindowFromPoint(at)==Handle(page))
                            {
                                int before=clicks;
                                try { await current.SendAsync(new {type="input.send",kind="MouseDown",code=1}); }
                                finally { await current.SendAsync(new {type="input.send",kind="MouseUp",code=1}); }
                                await Until(()=>clicks>before,"表格收到真实点击 "+tier,2000);
                            }
                            await NativeVideoWindow.BringFusionPlayerForwardAsync(page);
                        }
                        else Console.WriteLine($"未移动指针，存在目标={!target.IsEmpty} 位置未变化={untouched}");
                    }
                    bool foreground=GetForegroundWindow()==Handle(page);
                    bool inside=GetCursorPos(out var pos) && WindowFromPoint(pos)==Handle(page);
                    if(pointerTest&&foreground&&inside&&pos==last)
                    {
                        int prior=wheels;
                        await current.SendAsync(new {type="input.send",kind="Scroll",x=0,y=-120});
                        await Until(()=>wheels>prior,"表格收到真实注入的滚轮 "+tier,2500);
                    }
                    else Console.WriteLine($"保留输入保护，前台={foreground} 指针命中={inside}");
                    long scrollStart=player.OfficeBytes;
                    for(int index=1;index<=16;index++) {
                        sheet.Row=index;
                        sheet.InvalidateVisual();
                        await Task.Delay(145);
                    }
                    long scrolling=player.OfficeBytes-scrollStart;
                    await Task.Delay(1550);
                    long repair=player.OfficeBytes-scrollStart-scrolling;
                    if(failed!=null)throw failed;
                    Check(scrolling>0 && idle<scrolling && player.DecodedCount>=5,"静止流量低于相同行数滚动 "+tier);
                    long pcm=Interlocked.Read(ref audioBytes)-initialAudio;
                    if(options!=null)Check(pcm>=3840,"真实客户端收到了 Opus 解码后的声音 "+tier);
                    Console.WriteLine(JsonSerializer.Serialize(new {tier,first,idle,scrolling,repair,moves,clicks,wheels,pcm,frames=player.Frames,
                        width=player.Width,height=player.Height,report=player.OfficeReport}));
                    if (Environment.GetEnvironmentVariable("VD_ISOLATED_WINDOWS_FUSION_TEST") == "1")
                        await CheckWindowsOfficeAsync(current, page, player);
                }
                finally
                {
                    await current.StopMediaAsync();
                    current.ExtraBinary=null;
                }
            }
            if(pointerTest)Check(moves==3 && clicks==3 && wheels==3,"三档均命中系统鼠标坐标、点击及滚轮");
        }
        finally
        {
            if(restore is {} previous && GetCursorPos(out var point) && point==last && WindowFromPoint(point)==Handle(page))
                SetCursorPos(previous.X,previous.Y);
            page.Close();
            sink.Close();
        }
    }
}
