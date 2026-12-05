using System;
using System.IO.MemoryMappedFiles;
using System.Runtime.CompilerServices;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Threading;

namespace Aasc.Streamer.FrameSignals
{
    /// <summary>由采集端在共享纹理互斥内发布身份；不读取纹理像素，不安装新采集器。</summary>
    public static class CaptureSignals
    {
        private static readonly ConditionalWeakTable<object, Writer> Writers = new ConditionalWeakTable<object, Writer>();
        public static void Publish(object owner, IntPtr sharedHandle)
        {
            try
            {
                if (owner == null || sharedHandle == IntPtr.Zero) return;
                Writers.GetValue(owner, _ => new Writer()).Publish(sharedHandle);
            }
            catch (Exception) { /* 信号失败不影响原厂共享纹理解锁；宿主没有身份时恢复原提交。 */ }
        }

        private sealed class Writer
        {
            private MemoryMappedFile? mapping;
            private MemoryMappedViewAccessor? view;
            private IntPtr handle;
            private long sequence;
            internal void Publish(IntPtr sharedHandle)
            {
                if (handle != sharedHandle || view == null)
                {
                    Close();
                    // 同一交互会话的SYSTEM采集端写入，认证用户只读；名称不包含令牌或图像。
                    var permissions = new MemoryMappedFileSecurity();
                    permissions.AddAccessRule(new AccessRule<MemoryMappedFileRights>(WindowsIdentity.GetCurrent().User!, MemoryMappedFileRights.FullControl, AccessControlType.Allow));
                    permissions.AddAccessRule(new AccessRule<MemoryMappedFileRights>(
                        new SecurityIdentifier(WellKnownSidType.AuthenticatedUserSid, null), MemoryMappedFileRights.Read, AccessControlType.Allow));
                    mapping = MemoryMappedFile.CreateOrOpen(FrameSignalWire.Name(sharedHandle), FrameSignalWire.Size,
                        MemoryMappedFileAccess.ReadWrite, MemoryMappedFileOptions.None, permissions, System.IO.HandleInheritability.None);
                    view = mapping.CreateViewAccessor(0, FrameSignalWire.Size, MemoryMappedFileAccess.ReadWrite);
                    byte[] generation = Guid.NewGuid().ToByteArray();
                    view.Write(0, 0);
                    view.Write(8, BitConverter.ToInt64(generation, 0));
                    view.Write(16, BitConverter.ToInt64(generation, 8));
                    view.Write(24, 0L);
                    handle = sharedHandle; sequence = 0;
                }
                view.Write(24, ++sequence);
                Thread.MemoryBarrier();
                view.Write(0, FrameSignalWire.Magic);
            }
            private void Close()
            {
                view?.Dispose(); mapping?.Dispose(); view = null; mapping = null; handle = IntPtr.Zero;
            }
            ~Writer() { try { Close(); } catch (Exception) { } }
        }
    }
}
