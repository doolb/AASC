using System;
using System.Collections.Generic;
using System.IO;
using System.Text;
using SshSession.Shared.Protocol;
using SshSession.Shared.Security;

namespace SshSession.Server.Security
{
    /// <summary>
    /// 结构化脱敏审计日志记录器。
    /// 所有事件字段在落盘与回调前均经过 LogRedactor 脱敏，杜绝密码、私钥、令牌与完整敏感输出泄露。
    /// </summary>
    public sealed class AuditLogger : IDisposable
    {
        private readonly object _sync = new object();
        private readonly bool _writeToConsole;
        private readonly Action<string> _lineSink;
        private StreamWriter _fileWriter;
        private bool _disposed;

        public AuditLogger(string auditLogPath, bool writeToConsole, Action<string> lineSink)
        {
            _writeToConsole = writeToConsole;
            _lineSink = lineSink;

            if (!string.IsNullOrWhiteSpace(auditLogPath))
            {
                string dir = Path.GetDirectoryName(auditLogPath);
                if (!string.IsNullOrEmpty(dir) && !Directory.Exists(dir))
                {
                    Directory.CreateDirectory(dir);
                }

                FileStream fs = new FileStream(auditLogPath, FileMode.Append, FileAccess.Write, FileShare.Read);
                _fileWriter = new StreamWriter(fs, new UTF8Encoding(false));
                _fileWriter.AutoFlush = true;
            }
        }

        /// <summary>写入一条结构化脱敏审计记录。</summary>
        public void Log(string eventName, IDictionary<string, object> fields)
        {
            Dictionary<string, object> entry = new Dictionary<string, object>(StringComparer.Ordinal);
            entry["timestamp"] = ControlEnvelope.FormatUtcNow();
            entry["event"] = LogRedactor.RedactText(eventName ?? "unknown", 64);

            Dictionary<string, object> safeFields = LogRedactor.RedactFields(fields);
            foreach (KeyValuePair<string, object> kv in safeFields)
            {
                entry[kv.Key] = kv.Value;
            }

            string jsonLine = StrictJsonCodec.SerializeObject(entry, 65536, 16);

            lock (_sync)
            {
                if (_disposed)
                {
                    return;
                }

                if (_fileWriter != null)
                {
                    try { _fileWriter.WriteLine(jsonLine); } catch { }
                }

                if (_writeToConsole)
                {
                    try { Console.WriteLine("[AUDIT] " + jsonLine); } catch { }
                }

                if (_lineSink != null)
                {
                    try { _lineSink(jsonLine); } catch { }
                }
            }
        }

        public void Dispose()
        {
            lock (_sync)
            {
                if (_disposed)
                {
                    return;
                }
                _disposed = true;
                if (_fileWriter != null)
                {
                    try { _fileWriter.Dispose(); } catch { }
                    _fileWriter = null;
                }
            }
        }
    }
}
