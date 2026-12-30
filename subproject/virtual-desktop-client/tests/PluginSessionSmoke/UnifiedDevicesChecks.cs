using System.Net;
using System.Net.Sockets;
using System.Text.Json;
using VirtualDesktopClient.Shared;

internal static class UnifiedDevicesChecks
{
    internal static async Task RunAsync()
    {
        int passed=0;
        void Check(bool ok,string name)
        {
            if (!ok) throw new InvalidOperationException(name);
            passed++;
        }
        string root=Directory.CreateTempSubdirectory("vd-links-").FullName;
        string path=Path.Combine(root,"device-links.json");
        string localPath=Path.Combine(root,"devices.json");
        using DeviceList list=new(localPath);
        try
        {
            list.Load();
            DeviceLinks links=new(path);
            links.Load();
            var profile=new RelayAccountProfile(1,"wss://relay.invalid/devices","ca","","private-account","id-private","control");
            string scope=DeviceLinks.Scope(profile);
            RelayDevice host=new("pc-one","同名","host",true,null,"original.control",ReverseOnline:true,Gateway:new("my-gateway",38961,"fp"));
            RelayDevice second=host with {Id="pc-two",Gateway=null,Online=false,ReverseOnline=false};
            var lan=LocalEndpoint.Parse("192.168.1.61",38960);
            var local=new SavedDevice(lan.Address,lan.Port,"我的标签","AA:BB:CC:DD:EE:FF",true,true,300);
            list.Commit(list.Book.Store(local));
            DeviceRow[] Rows(string? identity=null) => DeviceRow.Join(list,links,identity??scope,[host,second]);
            Check(Rows().Length==3,"不可按同名合并");
            Check(links.Suggest(scope,host.Id,lan) && !links.Suggest(scope,host.Id,lan),"候选写入幂等");
            var suggestion=Rows().Single(r=>r.Host==host);
            Check(suggestion.Local==null && suggestion.Hint==lan && await suggestion.RouteAsync(list,false)==DeviceRoute.Public,
                "未经确认不能发送凭证");
            links.Confirm(scope,host,lan,true,list);
            links=new(path);
            links.Load();
            var pair=Rows().Single(r=>r.Host==host);
            Check(Rows().Length==2 && pair.Direct && pair.Local==local,"同一条设备保留名称、收藏和 MAC");
            Check(await pair.RouteAsync(list,false)==DeviceRoute.Original,"普通模式优先定向原协议发现");
            Check(DeviceRow.Filter(Rows(),"  我的标签 ",true,true).Single()==pair &&
                DeviceRow.Filter(Rows(),"MY-gate",false,false).Single()==pair &&
                DeviceRow.Filter(Rows(),"pc-two",false,false).Single().Host==second &&
                DeviceRow.Filter(Rows(),"168.1.61",false,false).Single()==pair,"统一过滤");
            Check(new[]{profile with {Account="x"},profile with {DeviceId="x"},profile with {RelayPin="x"},profile with {RelayUrl="x"}}
                .All(p=>Rows(DeviceLinks.Scope(p)).Length==3),"账号、设备、服务和信任配置隔离");
            Check(!links.Suggest(scope,host.Id,lan with {Port=39500}),"自动提示不改写手动绑定");
            try { links.Confirm(scope,second,lan,false,list); throw new Exception("占用其他绑定"); }
            catch (InvalidOperationException) { passed++; }
            var offline=DeviceRow.Join(list,links,scope,[host with {ReverseOnline=false,Gateway=null}]).Single();
            Check(await offline.RouteAsync(list,true)==DeviceRoute.Office && await offline.RouteAsync(list,false)==DeviceRoute.Original,
                "公网离线不阻塞本地办公或原协议");
            Check(DeviceRow.Join(list,links,null,[]).Single().Local==local,"不绑定仍可用");
            Check(!new[]{"private-account","id-private","pc-one","my-gateway","relay.invalid","AA:BB:"}.Any(File.ReadAllText(path).Contains),
                "关联文件只保留摘要、地址和模式");
            foreach(string ip in new[]{"127.0.0.1","169.254.1.1","10.1","172.32.0.1","100.64.1.1","203.0.113.1","::1","192.168.001.01","host.lan"})
            {
                var bad=JsonSerializer.SerializeToElement(new{type="session.ready",lanAddress=ip,lanPort=38960});
                Check(LocalEndpoint.Hint(bad)==null,"错误候选 "+ip);
            }
            Check(LocalEndpoint.Hint(JsonSerializer.SerializeToElement(new{type="session.ready",lanAddress=lan.Address,lanPort=lan.Port}))==lan &&
                LocalEndpoint.Hint(JsonSerializer.SerializeToElement(new{type="session.ready"}))==null,"新旧版本消息兼容");
            links.Unlink(scope,host.Id);
            Check(Rows().Length==3 && links.Direct(local),"解除关联保留本地地址");
            links.Confirm(scope,host,lan,false,list);
            links.ForgetScope(scope);
            Check(Rows().Length==3 && !links.Direct(local),"解绑移除本身份的关联，独立保留模式");
            links.Confirm(scope,host,lan,true,list);
            links.ForgetLocal(local.Id);
            Check(Rows().Length==3 && !links.Direct(local),"删除再添加不复用原关联");
            // 在本机实际创建拒绝与挂起的端口，避免对测试机器之外的设备发起检查。
            using var server=new TcpListener(IPAddress.Loopback,0);
            server.Start();
            var target=new SavedDevice("127.0.0.1",((IPEndPoint)server.LocalEndpoint).Port,"回环");
            list.Commit(list.Book.Store(target));
            var probe=pair with { Local=target,Direct=false };
            var waiting=probe.RouteAsync(list,true);
            using(var pending=await server.AcceptTcpClientAsync().WaitAsync(TimeSpan.FromSeconds(4)))
            {
                list.StopCheck();
                Check(await waiting==DeviceRoute.Stopped,"取消不能回退公网");
            }
            server.Stop();
            Check(await probe.RouteAsync(list,false)==DeviceRoute.Public && await probe.RouteAsync(list,true)==DeviceRoute.Public,
                "无法握手才返回公网");
            var other=LocalEndpoint.Parse("10.2.3.4",38960);
            links.Confirm(scope,second with {Name=new string('测',80)},other,true,list);
            Check(Rows().Single(r=>r.Host==second).Local?.Name==other.Address,"目录长名称不阻止保存本地地址");
            File.WriteAllText(path,"{}");
            var broken=new DeviceLinks(path);
            try { broken.Load(); throw new Exception("接受损坏记录"); } catch (InvalidDataException) { passed++; }
            try { broken.Suggest(scope,host.Id,lan); throw new Exception("覆盖损坏记录"); } catch(IOException) { passed++; }
            Check(File.ReadAllText(path)=="{}","保留损坏记录");
            Console.WriteLine($"统一设备关联、离线直连和回退通过 {passed} 项");
        }
        finally
        {
            File.Delete(path);
            File.Delete(localPath);
            Directory.Delete(root);
        }
    }
}
