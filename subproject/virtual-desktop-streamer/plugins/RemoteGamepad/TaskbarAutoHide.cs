using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Linq;
using System.Threading;

namespace Aasc.Streamer.Plugin.RemoteGamepad
{
    /// <summary>
    /// Windows 自动隐藏是同一桌面共享的设置。每条窗口连接有独立的使用权，只有第一个
    /// 使用者保存原值，最后一位离开才有权恢复。定时器不进入会话或网络锁，也不保存窗口清单。
    /// </summary>
    internal sealed class TaskbarAutoHide : IDisposable
    {
        internal sealed class Lease
        {
            private readonly TaskbarAutoHide owner;
            internal long Until;
            internal string? Status;
            internal Lease(TaskbarAutoHide owner) { this.owner=owner; }
            internal string? Update(bool? requested) => owner.Update(this,requested);
            internal void Release() => owner.Release(this);
        }

        // 正常清单间隔 1.5 秒。即使连接还在传输视频，清单停更后也独立回收。
        internal const int TimeoutMs = 10000;
        private const int MaxRetries = 3;
        private readonly object gate = new object();
        private readonly HashSet<Lease> users = new HashSet<Lease>();
        private readonly ITaskbar platform;
        private readonly Func<long> now;
        private TaskbarState? original;
        private Timer? timer;
        private int retries;
        private bool stopped;

        internal TaskbarAutoHide(ITaskbar platform, Func<long>? clock = null)
        {
            this.platform=platform;
            now=clock ?? (() => Stopwatch.GetTimestamp() / (Stopwatch.Frequency / 1000));
        }

        internal Lease Open() => new Lease(this);

        private void Clear(string status)
        {
            foreach (Lease user in users) user.Status=status;
            users.Clear();
        }

        private void Forget()
        {
            original=null;
            retries=0;
            timer?.Dispose();
            timer=null;
        }

        // 只有明确由本轮开启的设置才允许关闭。当前标志从外壳重新读取，保留期间改动的其他位。
        private string Restore()
        {
            if (original is not TaskbarState before) return "released";
            if (before.Hidden) { Forget(); return "kept"; }
            try
            {
                TaskbarState current=platform.Read();
                if (!current.SameBar(before) || !current.Hidden) { Forget(); return "changed"; }
                if (platform.SetAutoHide(current,false)) { Forget(); return "released"; }
            }
            catch (Exception) { /* 外壳正在响应桌面变化时可能短暂不可用。下一次检查仍须复核身份。 */ }
            if (++retries>=MaxRetries)
            {
                Trace.TraceWarning("远程任务栏自动隐藏未能确认恢复，请检查 Windows 任务栏设置");
                Forget();
            }
            return "restoreFailed";
        }

        private void Observe(long time)
        {
            if (original is not TaskbarState before) return;
            try
            {
                TaskbarState current=platform.Read();
                if (!current.SameBar(before) || !current.Hidden)
                {
                    // 用户手动关闭或 Explorer 已经更换，立即交还控制权。普通轮询永远不能再次开启。
                    Clear("changed");
                    Forget();
                    return;
                }
                if (!platform.Interactive) Clear("unavailable");
                if (!before.Hidden)
                    foreach (Lease user in users) user.Status=current.Revealed ? "visible" : "enabled";
                foreach (Lease expired in users.Where(user=>user.Until<=time).ToArray())
                {
                    users.Remove(expired);
                    expired.Status="expired";
                }
            }
            catch (Exception) { Clear("unavailable"); }
            if (users.Count==0) Restore();
        }

        internal void Sweep()
        {
            lock (gate)
            {
                if (stopped || original==null) return;
                Observe(now());
                timer?.Change(1000,Timeout.Infinite);
            }
        }

        private bool Begin()
        {
            if (original!=null) return users.Count>0;
            try
            {
                if (!platform.Interactive) return false;
                TaskbarState before=platform.Read();
                // 写入前保留原值。即使之后回读异常，仍有依据在同一任务栏上撤销。
                timer=new Timer(_=>Sweep(),null,1000,Timeout.Infinite);
                original=before;
                if (before.Hidden || platform.SetAutoHide(before,true)) return true;
                Forget();
            }
            catch (Exception) { Restore(); }
            return false;
        }

        private string? Update(Lease user, bool? requested)
        {
            lock (gate)
            {
                if (stopped) return "unavailable";
                if (requested==null && !users.Contains(user)) return user.Status;
                long time=now();
                Observe(time);
                if (requested==false)
                {
                    if (!users.Remove(user)) return user.Status ?? "released";
                    return user.Status=users.Count>0 ? "shared" : Restore();
                }
                if (requested==true && !users.Contains(user))
                {
                    if (!Begin()) return user.Status="unavailable";
                    users.Add(user);
                    user.Status=original?.Hidden==true ? "existing" : "enabled";
                }
                if (users.Contains(user)) user.Until=time+TimeoutMs;
                return user.Status;
            }
        }

        private void Release(Lease user)
        {
            lock (gate)
            {
                if (users.Remove(user) && users.Count==0) Restore();
                user.Status=null;
            }
        }

        public void Dispose()
        {
            lock (gate)
            {
                stopped=true;
                Clear("unavailable");
                // 正常停止时不能再依赖线程池回调，限次完成仍待确认的撤销。
                while (original!=null) Restore();
                Forget();
            }
        }
    }
}
