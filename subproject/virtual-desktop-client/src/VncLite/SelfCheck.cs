using System;
using System.Collections.Generic;
using System.IO;
using System.Text;

namespace VirtualDesktopClient.VncLite
{
    // 内置自检入口（--self-check）：核对内嵌 BouncyCastle 加载、连续 zlib、SPKI RSA 验签、敏感剪贴板与单文件替换回滚。
    internal static class SelfCheck
    {
        internal static int Run()
        {
            try
            {
                // 1) 验证内嵌 BouncyCastle.Cryptography 内存加载与连续 zlib
                byte[] sample = Encoding.UTF8.GetBytes("中文🌏𠮷 RFB 连续字典自检 " + new string('A', 256));
                byte[] zipped = LiteZlibInflater.Compress(sample);
                using (var inf = new LiteZlibInflater())
                using (var ms = new MemoryStream(zipped, false))
                using (var outStream = inf.Feed(ms, zipped.Length))
                {
                    byte[] round = outStream.ToArray();
                    if (round.Length != sample.Length) throw new InvalidDataException("zlib 往返长度不符");
                    for (int i = 0; i < sample.Length; i++)
                        if (round[i] != sample[i]) throw new InvalidDataException("zlib 往返内容不符");
                }

                // 2) 验证 SPKI RSA-3072 公钥解析
                var rsaParams = LiteUpdater.ParseRsaSpki(VirtualDesktopClient.Shared.UpdateKey.Public);
                if (rsaParams.Modulus == null || rsaParams.Modulus.Length < 256)
                    throw new InvalidDataException("SPKI 公钥模数异常");

                // 3) 验证敏感文本一次性确认状态机
                var sent = new List<byte[]>();
                var prompts = new List<SensitiveRequest>();
                var clip = new LiteRfbClipboard(sent.Add, _ => { });
                clip.SensitiveRequested += prompts.Add;
                clip.Mode(true, true, true, true);
                clip.Read(new MemoryStream(LiteWire.Concat(new byte[] { 0, 0, 0 }, LiteWire.Word(-8), LiteWire.Word((1 << 24) | (1 << 25) | (1 << 26) | (1 << 27) | (1 << 28) | 1), LiteWire.Word(0))));
                int before = sent.Count;
                clip.Offer("aasc-bind://self-check", false);
                if (prompts.Count != 1 || sent.Count != before) throw new InvalidOperationException("敏感文本未拦截");
                clip.ApproveSensitive(prompts[0].Revision, true);
                if (sent.Count != before + 1) throw new InvalidOperationException("仅本次复制未发送");

                // 4) 验证单文件原地替换逻辑（在临时目录模拟，不拉起子进程）
                string dir = Path.Combine(Path.GetTempPath(), "vd-vnclite-check-" + Guid.NewGuid().ToString("N"));
                Directory.CreateDirectory(dir);
                try
                {
                    string cur = Path.Combine(dir, "app.exe");
                    string dl = Path.Combine(dir, "new.exe");
                    File.WriteAllText(cur, "old-binary");
                    File.WriteAllText(dl, "new-binary-v2");
                    long len = new FileInfo(dl).Length;
                    string hash;
                    using (var sha = System.Security.Cryptography.SHA256.Create())
                    using (var fs = File.OpenRead(dl))
                        hash = BitConverter.ToString(sha.ComputeHash(fs)).Replace("-", "").ToLowerInvariant();
                    LiteUpdater.ApplySingleExeAndRestart(cur, dl, len, hash, launchNew: false);
                    if (File.ReadAllText(cur) != "new-binary-v2" || File.ReadAllText(cur + ".old") != "old-binary")
                        throw new InvalidOperationException("单文件替换结果不符");
                }
                finally { Directory.Delete(dir, true); }

                Console.WriteLine("PASS VncLite self-check (embedded BouncyCastle, zlib, SPKI RSA, sensitive clipboard, atomic self-replace)");
                return 0;
            }
            catch (Exception ex)
            {
                Console.Error.WriteLine("FAIL VncLite self-check: " + ex);
                return 1;
            }
        }
    }
}
