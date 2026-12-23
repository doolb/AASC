#if VD_TEST_PROFILE
using Android.Content;
using Android.Widget;
using Android.Views;
using System.Security.Cryptography;

namespace VirtualDesktopClient.Android;

// 真机只在独立包中验证应用私有的内容，不读取、覆盖或清空用户的系统剪贴板。
public sealed partial class UnifiedActivity
{
    // 绑定到本次活动实例，避免影响其他页面。通过 Android 的 Parcel 往返，核对来源标记及 URI 序列化。
    // 测试结束只清空内容，保留隔离对象直到界面销毁，故迟到的插件回调也不能访问系统剪贴板。
    internal sealed class ValidationClips
    {
        private ClipData? clip;
        internal bool Reject {get;set;}
        internal ClipData? PrimaryClip {
            get=>Reject?throw new UnauthorizedAccessException():clip;
            set{
                if(Reject)throw new UnauthorizedAccessException();
                ArgumentNullException.ThrowIfNull(value);
                var parcel=global::Android.OS.Parcel.Obtain();
                try{
                    value.WriteToParcel(parcel,0);
                    parcel.SetDataPosition(0);
                    var copy=ClipData.Creator!.CreateFromParcel(parcel) as ClipData??throw new IOException();
                    clip?.Dispose();
                    clip=copy;
                }finally{parcel.Recycle();}
            }
        }
        internal void Clear(){clip?.Dispose();clip=null;}
    }
    internal ValidationClips? PrivateClips {get;private set;}

    private async Task ProbeClipboardAsync(string endpoint,string challenge)
    {
        if(!global::System.Environment.Is64BitProcess||global::System.Runtime.InteropServices.RuntimeInformation.ProcessArchitecture!=global::System.Runtime.InteropServices.Architecture.Arm64||
            !int.TryParse(endpoint,out int number)||number is <1024 or >65535||
            challenge.Length!=32||!challenge.All(char.IsAsciiHexDigitLower))throw new InvalidOperationException();
        idleTest=waitingFocus=true;
        await WaitForTest(()=>foreground&&HasWindowFocus,16000);
        waitingFocus=false;
        var manager=PrivateClips=new ValidationClips();
        void Copy(string value)=>manager.PrimaryClip=ClipData.NewPlainText("VDValidation",value);
        string? Text()=>manager.PrimaryClip?.GetItemAt(0)?.Text?.ToString();
        void Check(bool ok,[global::System.Runtime.CompilerServices.CallerLineNumber]int line=0){
            if(ok)return;
            Record("clip check "+line);throw new InvalidOperationException();
        }
        void Press(View button){
            CheckIdle();Check(button.Enabled);
            // Switch 只订阅 CheckedChange，PerformClick 返回值不能代表开关是否变化。
            if(button==clipboardSync){
                bool before=clipboardSync.Checked;
                clipboardSync.PerformClick();Check(before!=clipboardSync.Checked);return;
            }
            Check(button.PerformClick());
        }
        async Task Join(bool allowed=true)
        {
            CheckIdle();address.Text="127.0.0.1";port.Text=number.ToString();token.Text=challenge;
            Press(connect);
            await WaitForTest(()=>!connecting&&session?.Ready==true,18000);
            foreach(var button in new View[]{clipboardPush,clipboardPull,clipboardImagePush,clipboardImagePull,clipboardSync})
                Check(button.Enabled==allowed);
            Check(!clipboardSync.Checked);
        }
        async Task Leave()
        {
            if(clipboardSync.Checked)Press(clipboardSync);
            Press(disconnect);
            await WaitForTest(()=>!disconnecting&&session==null&&connect.Enabled);
            Check(clipboardBitmap==null&&lastSyncedClipboard==null&&lastSyncedClipboardImageHash==null&&
                pendingClipboardPullId==null&&!clipboardImagePull.Enabled&&clipboardImageView.Visibility==ViewStates.Gone);
        }
        async Task Pull(string expected)
        {
            Press(clipboardPull);
            await WaitForTest(()=>pendingClipboardPullId==null&&Text()==expected);
        }
        // 只访问本应用生成的剪贴板 URI 和本轮回环服务。用私有数据源拒绝读写，验证失败后可手动重试。
        const string seed="本轮临时起点",chinese="只在隔离端往返·中文🙂",original="初始剪贴板";
        Copy(seed);Check(Text()==seed);Record("clip seed");
        try{
            await Join();Check(Text()==seed);
            manager.Reject=true;
            Press(clipboardPush);Check(status.Text?.Contains("无法读取本机剪贴板")==true);
            Press(clipboardPull);
            await WaitForTest(()=>pendingClipboardPullId==null&&status.Text?.Contains("无法写入本机剪贴板")==true);
            manager.Reject=false;
            Check(Text()==seed&&lastSyncedClipboard==null);
            Record("clip rejected");
            await Pull(original);
            Copy(chinese);Press(clipboardPush);
            await WaitForTest(()=>status.Text=="已同步到宿主剪贴板");
            Copy(seed);await Pull(chinese);
            Record("clip manual");
            Press(clipboardSync);
            await Task.Delay(450);CheckIdle();Record("clip enabled");
            Copy("本轮自动文本");SyncLocalClipboardToHost();SyncLocalClipboardToHost();
            await WaitForTest(()=>status.Text=="已同步到宿主剪贴板");
            Record("clip pushed");Copy("vdm1."+new string('a',43));SyncLocalClipboardToHost();
            Copy(seed);await Pull("本轮自动文本");
            Record("clip automatic");
            // 此次主动拉取的真实 PNG 带有无害填充块。系统解码后再编码会得到同像素的不同字节。
            Press(clipboardImagePull);
            await WaitForTest(()=>clipboardBitmap!=null&&manager.PrimaryClip?.GetItemAt(0)?.Uri!=null,35000);
            Record("clip opened");
            var uri=manager.PrimaryClip!.GetItemAt(0)!.Uri!;
            Check(uri.Authority==ClipboardImageProvider.Authority);
            using(var stream=ContentResolver!.OpenInputStream(uri)??throw new IOException()){
                using var copy=new MemoryStream();
                stream.CopyTo(copy);Check(copy.Length==8*1024*1024);
                Check(Convert.ToHexString(SHA256.HashData(copy.ToArray()))==lastSyncedClipboardImageHash);
            }
            Record("clip received");
            SyncLocalClipboardToHost();SyncLocalClipboardToHost();
            await Task.Delay(550);CheckIdle();
            Press(clipboardSync);
            status.Text="";Press(clipboardImagePush);
            await WaitForTest(()=>status.Text=="图片已同步到宿主剪贴板",15000);
            Record("clip resent");
            // 用户主动发送后再次取回。图像字节可因系统编码变化，像素、地址隔离和错误恢复需分别检查。
            int color=clipboardBitmap!.GetPixel(0,0);
            Press(clipboardImagePull);
            await WaitForTest(()=>manager.PrimaryClip?.GetItemAt(0)?.Uri is {} current&&!current.Equals(uri),16000);
            Check(clipboardBitmap.Width==1&&clipboardBitmap.Height==1&&clipboardBitmap.GetPixel(0,0)==color);
            var active=manager.PrimaryClip!.GetItemAt(0)!.Uri!;
            bool revoked=false;
            try{using var old=ContentResolver!.OpenInputStream(uri);revoked=old==null;}
            catch(Java.IO.FileNotFoundException){revoked=true;}
            Check(revoked);
            byte[] header=new byte[33];
            using(var file=ContentResolver!.OpenInputStream(active)??throw new IOException())file.ReadExactly(header);
            foreach(var bad in new[]{header,new byte[8*1024*1024+1]}){
                header.CopyTo(bad,0);
                using var rejected=ClipboardImageProvider.CopyImage(this,bad,out string reason);
                Check(rejected==null&&reason.Length>0&&active.Equals(manager.PrimaryClip!.GetItemAt(0)!.Uri));
            }
            using(var file=ContentResolver!.OpenInputStream(active)??throw new IOException())Check(file.ReadByte()==137);
            Record("clip isolated");
            await Leave();

            // 切换后在同一个 UI 调用栈内重新开启同步并触发读取，防止新宿主的文本回执先覆盖上一份图片。
            await Join();Press(clipboardSync);SyncLocalClipboardToHost();
            await Task.Delay(500);CheckIdle();await Pull(original);
            Record("clip second");
            await Leave();
            await Join();Press(clipboardSync);SyncLocalClipboardToHost();
            await Task.Delay(500);CheckIdle();
            // 只有 Intent 的项目不能伪装成纯文本同步。合成 Intent 没有目标且从不执行。
            manager.PrimaryClip=ClipData.NewIntent("VDValidation",new Intent("com.aasc.validation.NO_ACTION"));
            SyncLocalClipboardToHost();
            await Task.Delay(350);CheckIdle();
            await Leave();
            Record("clip third");
            await Join(false);await Leave();Record("clip denied");
        }finally{manager.Clear();}
    }
}
#endif
