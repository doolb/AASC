using Android.App;
using Android.Content;
using VirtualDesktopClient.Native;

namespace VirtualDesktopClient.Android;

public sealed partial class NativeDesktopActivity
{
    private Task<RdpDecision> ConfirmCertificate(RdpCertificate problem,CancellationToken token)
    {
        var result=new TaskCompletionSource<RdpDecision>(TaskCreationOptions.RunContinuationsAsynchronously);
        RunOnUiThread(()=>{
            if(token.IsCancellationRequested || session==null || !resumed || IsFinishing || IsDestroyed)
            {result.TrySetResult(RdpDecision.Cancel);return;}
            using var builder=new AlertDialog.Builder(this);
            builder.SetTitle("是否继续连接这台电脑？");
            builder.SetMessage(problem.Details);
            builder.SetPositiveButton("仅本次连接",(_,_)=>result.TrySetResult(RdpDecision.Once));
            builder.SetNeutralButton("记住此指纹",(_,_)=>result.TrySetResult(RdpDecision.Remember));
            builder.SetNegativeButton("取消",(_,_)=>result.TrySetResult(RdpDecision.Cancel));
            var dialog=builder.Create();
            if(dialog==null){result.TrySetResult(RdpDecision.Cancel);return;}
            dialog.SetCanceledOnTouchOutside(false);
            var canceled=token.Register(()=>RunOnUiThread(()=>{if(dialog.IsShowing)dialog.Dismiss();}));
            dialog.DismissEvent+=(_,_)=>{canceled.Dispose();result.TrySetResult(RdpDecision.Cancel);};
            if(token.IsCancellationRequested){canceled.Dispose();result.TrySetResult(RdpDecision.Cancel);return;}
            dialog.Show();
            dialog.GetButton((int)DialogButtonType.Negative)?.RequestFocus();
#if VD_TEST_PROFILE
            // 仅对一次性回环夹具、已由独立测试通道核对的证书操作本应用自己的对话框。
            if(fixturePin!=null && problem.Endpoint.StartsWith("127.0.0.1:",StringComparison.Ordinal) &&
                string.Equals(fixturePin,problem.Fingerprint,StringComparison.OrdinalIgnoreCase))
                dialog.GetButton((int)DialogButtonType.Neutral)?.PerformClick();
#endif
        });
        return result.Task;
    }
}
