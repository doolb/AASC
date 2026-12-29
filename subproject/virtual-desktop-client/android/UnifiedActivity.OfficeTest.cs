#if VD_TEST_PROFILE
using System.Text.Json;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient.Android;

public sealed partial class UnifiedActivity
{
    // 仅独立验收包可消费 adb run-as 写入的标记。完全使用本机网卡，不接受外部指定的地址、端口或命令。
    private bool OpenOfficeProbe()
    {
        string marker = Path.Combine(FilesDir!.AbsolutePath, "office-transport.once");
        if (!File.Exists(marker)) return false;
        File.Delete(marker);
        _ = CheckOfficeTransportAsync();
        return true;
    }

    private async Task CheckOfficeTransportAsync()
    {
        string result;
        string stage = "启动";
        try
        {
            using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(38));
            CancellationToken token = timeout.Token;
            async Task<byte[]> Read(OfficePeer end, byte kind)
            {
                OfficeRecord record = await end.ReadAsync(token);
                if (record.Kind != kind) throw new InvalidDataException("办公通道方向不正确");
                return record.Data;
            }
            for (int round = 0; round < 3; round++)
            {
                stage = "加载原生传输";
                await using OfficePeer viewer = new();
                await using OfficePeer host = new();
                stage = "本机候选";
                await viewer.WriteAsync(OfficeRecord.Init, JsonSerializer.SerializeToUtf8Bytes(new { server = false }), token);
                await host.WriteAsync(OfficeRecord.Init, JsonSerializer.SerializeToUtf8Bytes(new { server = true }), token);
                byte[] offer = await Read(viewer, OfficeRecord.Candidates);
                byte[] answer = await Read(host, OfficeRecord.Candidates);
                stage = "双端就绪";
                await host.WriteAsync(OfficeRecord.Candidates, offer, token);
                await viewer.WriteAsync(OfficeRecord.Candidates, answer, token);
                foreach (OfficePeer end in new[] { viewer, host })
                {
                    var path = JsonSerializer.Deserialize<OfficePath>(await Read(end, OfficeRecord.Connected), JsonSerializerOptions.Web);
                    if (path is not { Relayed: false, Local: "host", Remote: "host" })
                        throw new InvalidDataException("本机直连路径错误");
                }
                stage = "控制和画面";
                byte[] content = new byte[OfficeWire.MaxPacket + 1];
                Random.Shared.NextBytes(content);
                await viewer.WriteAsync(OfficeRecord.Control, content.AsMemory(0, 192), token);
                byte[] command = await Read(host, OfficeRecord.Control);
                await host.WriteAsync(OfficeRecord.Display, content, token);
                byte[] display = await Read(viewer, OfficeRecord.Display);
                if (!command.AsSpan().SequenceEqual(content.AsSpan(0, 192)) || !display.AsSpan().SequenceEqual(content))
                    throw new InvalidDataException("办公数据不一致");
                stage = "关闭";
                viewer.Abort();
                viewer.Abort();
            }
            stage = "取消握手";
            await using (var pending = new OfficePeer())
            {
                await pending.WriteAsync(OfficeRecord.Init, JsonSerializer.SerializeToUtf8Bytes(new { server = false }), token);
                await Read(pending, OfficeRecord.Candidates);
                pending.Abort();
            }
            result = "office-native PASS rounds=3 display=98305 cancel=1";
        }
        catch (Exception error)
        {
            result = $"office-native FAIL {stage} {error.GetBaseException().GetType().Name}";
        }
        global::Android.Util.Log.Info("VDValidation", result);
        if (!IsDestroyed) Finish();
    }
}
#endif
