using Android.App;
using Android.Content;
using Android.Views;
using Android.Widget;
using VirtualDesktopClient.Shared;
using DocumentUri = Android.Net.Uri;

namespace VirtualDesktopClient.Android;

/// <summary>
/// Android 原协议公网模式「收发文件」面板：复用 Phase 4A 辅助插件通道（Plugin DataChannel）与系统 SAF 文档选择器，
/// 在不中断原协议音画连接的前提下直接上传与另存下载文件。
/// </summary>
public sealed partial class MainActivity
{
    // 独立请求号区间，避免与证书选择（47091）和键位映射冲突。
    private const int PublicFilePickerStart = 0x4100, PublicFilePickerEnd = 0x4eff;
    private int nextPublicFilePickerCode = PublicFilePickerStart, activePublicFilePickerCode;
    private TaskCompletionSource<Intent?>? publicFilePicker;
    private FileTransferClient? auxFileClient;
    private LinearLayout publicFilesSection = null!, publicFileOutbox = null!, publicFileLog = null!;
    private TextView publicFileHint = null!;
    private Button publicFileUploadBtn = null!, publicFileRefreshBtn = null!;

    private void BuildPublicFiles(NativeUi ui, LinearLayout devicePanel)
    {
        publicFilesSection = ui.Column();
        publicFilesSection.Visibility = ViewStates.Gone;
        publicFilesSection.AddView(ui.Text("收发文件（公网辅助通道）", 16));
        publicFileHint = ui.Text("等待辅助插件文件授权…", 12, "#66758C");
        publicFilesSection.AddView(publicFileHint);
        var btnRow = ui.Row();
        publicFileUploadBtn = ui.Button("选择文件发送", () => _ = SelectPublicUploadsAsync(), true);
        publicFileRefreshBtn = ui.Button("刷新可下载文件", () => _ = RefreshPublicDownloadsAsync());
        btnRow.AddView(publicFileUploadBtn, new LinearLayout.LayoutParams(0, -2, 1));
        btnRow.AddView(publicFileRefreshBtn, new LinearLayout.LayoutParams(0, -2, 1));
        publicFilesSection.AddView(btnRow);
        publicFileOutbox = ui.Column();
        publicFileLog = ui.Column();
        publicFilesSection.AddView(publicFileOutbox);
        publicFilesSection.AddView(publicFileLog);
        publicFilesSection.AddView(ui.Button("清除已结束记录", () => auxFileClient?.Clear()));
        devicePanel.AddView(publicFilesSection);
    }

    private void BindPublicFiles(FileTransferClient? client)
    {
        if (auxFileClient != client)
        {
            activePublicFilePickerCode = 0;
            publicFilePicker?.TrySetCanceled();
            publicFilePicker = null;
            if (auxFileClient != null) auxFileClient.Changed = null;
            auxFileClient = client;
            publicFileOutbox.RemoveAllViews();
            publicFileLog.RemoveAllViews();
        }
        bool enabled = client?.Enabled == true;
        publicFilesSection.Visibility = enabled ? ViewStates.Visible : ViewStates.Gone;
        publicFileUploadBtn.Enabled = client?.Write == true;
        publicFileRefreshBtn.Enabled = client?.Read == true;
        publicFileHint.Text = enabled
            ? $"公网辅助插件传输（不中断音画），单文件上限 {client!.Limit / 1048576} MiB，最多 8 个任务。"
            : "当前连接未授予文件读写权限";
        if (client != null)
        {
            client.Changed = () =>
            {
                if (!IsDestroyed) RunOnUiThread(() => { if (!IsDestroyed && auxFileClient == client) RenderPublicFiles(client); });
            };
        }
    }

    private void RenderPublicFiles(FileTransferClient client)
    {
        if (auxFileClient != client) return;
        var ui = new NativeUi(this);
        publicFileLog.RemoveAllViews();
        foreach (var job in client.Jobs.OrderBy(j => j.Done).ThenBy(j => j.Phase))
        {
            publicFileLog.AddView(ui.Text(job.Summary, 12));
            if (!job.CanChange) continue;
            var row = ui.Row();
            row.AddView(ui.Button(job.Pausing ? "继续" : "暂停", () =>
            {
                if (job.Pausing) job.Resume(); else job.Pause();
                if (auxFileClient == client) RenderPublicFiles(client);
            }), new LinearLayout.LayoutParams(0, -2, 1));
            row.AddView(ui.Button("取消", job.Cancel), new LinearLayout.LayoutParams(0, -2, 1));
            publicFileLog.AddView(row);
        }
    }

    private Task<Intent?> ChoosePublicDocumentsAsync(string? createFileName)
    {
        if (publicFilePicker != null || IsDestroyed) throw new InvalidOperationException("文件选择器正在使用中");
        var intent = new Intent(createFileName == null ? Intent.ActionOpenDocument : Intent.ActionCreateDocument);
        intent.AddCategory(Intent.CategoryOpenable);
        if (createFileName == null)
        {
            intent.SetType("*/*");
            intent.PutExtra(Intent.ExtraAllowMultiple, true);
        }
        else
        {
            intent.SetType("application/octet-stream");
            intent.PutExtra(Intent.ExtraTitle, createFileName);
        }
        ReleaseControls();
        if (nextPublicFilePickerCode > PublicFilePickerEnd) throw new IOException("请重新进入会话后再选择文件");
        int code = activePublicFilePickerCode = nextPublicFilePickerCode++;
        var tcs = publicFilePicker = new TaskCompletionSource<Intent?>(TaskCreationOptions.RunContinuationsAsynchronously);
        try { StartActivityForResult(intent, code); }
        catch { activePublicFilePickerCode = 0; publicFilePicker = null; throw; }
        return tcs.Task;
    }

    private bool FinishPublicFileSelection(int requestCode, Result resultCode, Intent? data)
    {
        if (requestCode is < PublicFilePickerStart or > PublicFilePickerEnd) return false;
        if (requestCode != activePublicFilePickerCode || publicFilePicker == null) return true;
        var tcs = publicFilePicker;
        activePublicFilePickerCode = 0;
        publicFilePicker = null;
        tcs.TrySetResult(resultCode == Result.Ok ? data : null);
        return true;
    }

    private TransferItem IdentifyPublicDocument(DocumentUri uri)
    {
        if (uri.Scheme != "content") throw new UnauthorizedAccessException();
        using var cursor = ContentResolver!.Query(uri, new[] { "_display_name", "_size" }, null, null, null);
        if (cursor == null || !cursor.MoveToFirst() || cursor.IsNull(0) || cursor.IsNull(1))
            throw new InvalidDataException("无法读取文档名称或大小");
        return new TransferItem(cursor.GetString(0)!, cursor.GetLong(1));
    }

    private async Task SelectPublicUploadsAsync()
    {
        if (auxFileClient is not { Write: true } client) return;
        try
        {
            var result = await ChoosePublicDocumentsAsync(null);
            if (auxFileClient != client) return;
            if (result == null) { publicFileHint.Text = "已取消选择"; return; }
            var uris = new List<DocumentUri>();
            if (result.ClipData is { } clips)
            {
                if (clips.ItemCount > 8) { publicFileHint.Text = "每次最多选择 8 项"; return; }
                for (int i = 0; i < clips.ItemCount; i++)
                    if (clips.GetItemAt(i)?.Uri is { } u) uris.Add(u);
            }
            else if (result.Data != null) uris.Add(result.Data);
            if (uris.Count == 0) return;
            foreach (var uri in uris)
            {
                var item = await Task.Run(() => IdentifyPublicDocument(uri));
                if (auxFileClient != client) return;
                client.Upload(item, () => ContentResolver!.OpenInputStream(uri) ?? throw new UnauthorizedAccessException());
            }
        }
        catch (Exception ex)
        {
            if (auxFileClient == client) publicFileHint.Text = "发送失败：" + ex.GetBaseException().Message;
        }
    }

    private async Task RefreshPublicDownloadsAsync()
    {
        if (auxFileClient is not { Read: true } client) return;
        publicFileRefreshBtn.Enabled = false;
        publicFileOutbox.RemoveAllViews();
        try
        {
            var items = await client.ListAsync();
            if (auxFileClient != client) return;
            var ui = new NativeUi(this);
            publicFileHint.Text = items.Length == 0 ? "宿主发件箱暂无文件" : "点击下方文件接收，校验完成后由系统选择器另存。";
            foreach (var item in items)
            {
                var captured = item;
                publicFileOutbox.AddView(ui.Button($"接收 {captured.Name} · {captured.Size:N0} B", () =>
                {
                    try
                    {
                        client.Download(captured, CacheDir!.AbsolutePath, (tempPath, token) => SavePublicDocumentAsync(client, captured.Name, tempPath, token));
                    }
                    catch (Exception ex)
                    {
                        publicFileHint.Text = "无法接收：" + ex.GetBaseException().Message;
                    }
                }));
            }
        }
        catch (Exception ex)
        {
            if (auxFileClient == client) publicFileHint.Text = "获取列表失败：" + ex.GetBaseException().Message;
        }
        finally
        {
            if (auxFileClient == client) publicFileRefreshBtn.Enabled = client.Read;
        }
    }

    private async Task SavePublicDocumentAsync(FileTransferClient client, string name, string tempPath, CancellationToken token)
    {
        var chosen = new TaskCompletionSource<Intent?>(TaskCreationOptions.RunContinuationsAsynchronously);
        RunOnUiThread(async () =>
        {
            if (auxFileClient != client || token.IsCancellationRequested) { chosen.TrySetCanceled(); return; }
            try { chosen.TrySetResult(await ChoosePublicDocumentsAsync(name)); }
            catch (Exception ex) { chosen.TrySetException(ex); }
        });
        var response = await chosen.Task.WaitAsync(token);
        if (response?.Data is not { Scheme: "content" } uri) throw new OperationCanceledException();
        token.ThrowIfCancellationRequested();
        using var output = ContentResolver!.OpenOutputStream(uri, "wt") ?? throw new UnauthorizedAccessException();
        using var input = System.IO.File.OpenRead(tempPath);
        await input.CopyToAsync(output, 65536, token);
        await output.FlushAsync(token);
    }
}
