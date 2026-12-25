using System;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;

namespace SshSession.Tests.TestHelpers
{
    /// <summary>
    /// 仅供自动化测试使用的 .NET Framework 4.0 自签 TLS 1.2 测试证书生成器。
    /// 优先通过 CAPI PROV_RSA_AES (24) 生成临时 RSA-2048 证书；
    /// 若受限环境下未签名测试进程无权直接写入系统密钥容器，则回退使用系统自带 PowerShell
    /// New-SelfSignedCertificate 创建临时测试证书，并在测试结束时自动从 CurrentUser\My 清除。
    /// </summary>
    internal sealed class EphemeralTestCertificate : IDisposable
    {
        private readonly X509Certificate2 _certificate;
        private readonly string _storeThumbprintToDelete;
        private IntPtr _certContext;
        private RSACryptoServiceProvider _rsa;
        private bool _disposed;

        internal EphemeralTestCertificate(
            X509Certificate2 certificate,
            IntPtr certContext,
            RSACryptoServiceProvider rsa,
            string storeThumbprintToDelete)
        {
            _certificate = certificate;
            _certContext = certContext;
            _rsa = rsa;
            _storeThumbprintToDelete = storeThumbprintToDelete;
        }

        public X509Certificate2 Certificate
        {
            get { return _certificate; }
        }

        public void Dispose()
        {
            if (_disposed) return;
            _disposed = true;
            try { _certificate.Reset(); } catch { }
            if (_certContext != IntPtr.Zero)
            {
                SelfSignedCertFactory.ReleaseCertContext(_certContext);
                _certContext = IntPtr.Zero;
            }
            if (_rsa != null)
            {
                try { _rsa.PersistKeyInCsp = false; } catch { }
                try { _rsa.Dispose(); } catch { }
                _rsa = null;
            }
            if (!string.IsNullOrEmpty(_storeThumbprintToDelete))
            {
                SelfSignedCertFactory.RemoveStoreCertQuietly(_storeThumbprintToDelete);
            }
        }
    }

    internal static class SelfSignedCertFactory
    {
        private const int ProvRsaAes = 24;
        private const string ProviderName = "Microsoft Enhanced RSA and AES Cryptographic Provider";
        private const uint X509AsnEncoding = 0x00000001;
        private const uint CertX500NameStr = 3;
        private const uint AtKeyExchange = 1;
        private const string OidRsaSha256 = "1.2.840.113549.1.1.11";

        public static EphemeralTestCertificate CreateTemporaryTlsServerCert(string commonName)
        {
            string thumbEnv = Environment.GetEnvironmentVariable("SSHLD_TEST_CERT_THUMBPRINT");
            if (!string.IsNullOrWhiteSpace(thumbEnv))
            {
                X509Store store = new X509Store(StoreName.My, StoreLocation.CurrentUser);
                store.Open(OpenFlags.ReadOnly);
                try
                {
                    X509Certificate2Collection found = store.Certificates.Find(X509FindType.FindByThumbprint, thumbEnv.Trim(), false);
                    if (found.Count == 0)
                    {
                        throw new InvalidOperationException("在 CurrentUser\\My 中找不到 SSHLD_TEST_CERT_THUMBPRINT 指定的测试证书");
                    }
                    return new EphemeralTestCertificate(found[0], IntPtr.Zero, null, null);
                }
                finally
                {
                    store.Close();
                }
            }

            string pfxEnv = Environment.GetEnvironmentVariable("SSHLD_TEST_PFX_PATH");
            if (!string.IsNullOrWhiteSpace(pfxEnv) && File.Exists(pfxEnv))
            {
                string pwd = Environment.GetEnvironmentVariable("SSHLD_TEST_PFX_PASSWORD") ?? string.Empty;
                X509Certificate2 fromPfx = new X509Certificate2(
                    pfxEnv,
                    pwd,
                    X509KeyStorageFlags.Exportable | X509KeyStorageFlags.UserKeySet);
                return new EphemeralTestCertificate(fromPfx, IntPtr.Zero, null, null);
            }

            try
            {
                return CreateViaCapi(commonName);
            }
            catch (CryptographicException)
            {
                return CreateViaCurrentUserStore(commonName);
            }
        }

        private static EphemeralTestCertificate CreateViaCapi(string commonName)
        {
            string containerName = "sshld-test-tls-" + Guid.NewGuid().ToString("N");
            CspParameters csp = new CspParameters(ProvRsaAes, ProviderName, containerName);
            csp.KeyNumber = (int)KeyNumber.Exchange;

            RSACryptoServiceProvider rsa = null;
            IntPtr certContext = IntPtr.Zero;
            IntPtr nameBytesPtr = IntPtr.Zero;
            IntPtr algoOidPtr = IntPtr.Zero;

            try
            {
                rsa = new RSACryptoServiceProvider(2048, csp);
                rsa.PersistKeyInCsp = true;
                rsa.ExportCspBlob(false);

                string x500 = "CN=" + (string.IsNullOrWhiteSpace(commonName) ? "127.0.0.1" : commonName);
                uint encodedLen = 0;
                if (!CertStrToNameW(X509AsnEncoding, x500, CertX500NameStr, IntPtr.Zero, IntPtr.Zero, ref encodedLen, IntPtr.Zero))
                {
                    throw new Win32Exception(Marshal.GetLastWin32Error(), "CertStrToNameW 计算长度失败");
                }

                nameBytesPtr = Marshal.AllocHGlobal((int)encodedLen);
                if (!CertStrToNameW(X509AsnEncoding, x500, CertX500NameStr, IntPtr.Zero, nameBytesPtr, ref encodedLen, IntPtr.Zero))
                {
                    throw new Win32Exception(Marshal.GetLastWin32Error(), "CertStrToNameW 编码主题名失败");
                }

                CRYPTOAPI_BLOB subjectBlob = new CRYPTOAPI_BLOB();
                subjectBlob.cbData = encodedLen;
                subjectBlob.pbData = nameBytesPtr;

                CRYPT_KEY_PROV_INFO keyProv = new CRYPT_KEY_PROV_INFO();
                keyProv.pwszContainerName = containerName;
                keyProv.pwszProvName = ProviderName;
                keyProv.dwProvType = (uint)ProvRsaAes;
                keyProv.dwFlags = 0;
                keyProv.cProvParam = 0;
                keyProv.rgProvParam = IntPtr.Zero;
                keyProv.dwKeySpec = AtKeyExchange;

                algoOidPtr = Marshal.StringToHGlobalAnsi(OidRsaSha256);
                CRYPT_ALGORITHM_IDENTIFIER sigAlgo = new CRYPT_ALGORITHM_IDENTIFIER();
                sigAlgo.pszObjId = algoOidPtr;

                SYSTEMTIME startTime = ToSystemTime(DateTime.UtcNow.AddMinutes(-10));
                SYSTEMTIME endTime = ToSystemTime(DateTime.UtcNow.AddDays(2));

                certContext = CertCreateSelfSignCertificate(
                    IntPtr.Zero,
                    ref subjectBlob,
                    0,
                    ref keyProv,
                    ref sigAlgo,
                    ref startTime,
                    ref endTime,
                    IntPtr.Zero);

                if (certContext == IntPtr.Zero)
                {
                    throw new Win32Exception(Marshal.GetLastWin32Error(), "CertCreateSelfSignCertificate 失败");
                }

                X509Certificate2 cert = new X509Certificate2(certContext);
                EphemeralTestCertificate holder = new EphemeralTestCertificate(cert, certContext, rsa, null);
                certContext = IntPtr.Zero;
                rsa = null;
                return holder;
            }
            finally
            {
                if (algoOidPtr != IntPtr.Zero) Marshal.FreeHGlobal(algoOidPtr);
                if (nameBytesPtr != IntPtr.Zero) Marshal.FreeHGlobal(nameBytesPtr);
                if (certContext != IntPtr.Zero) CertFreeCertificateContext(certContext);
                if (rsa != null)
                {
                    try { rsa.PersistKeyInCsp = false; } catch { }
                    try { rsa.Dispose(); } catch { }
                }
            }
        }

        private static EphemeralTestCertificate CreateViaCurrentUserStore(string commonName)
        {
            string dns = string.IsNullOrWhiteSpace(commonName) ? "127.0.0.1" : commonName;
            string psScript =
                "$c = New-SelfSignedCertificate -DnsName '" + dns.Replace("'", string.Empty) +
                "' -CertStoreLocation 'Cert:\\CurrentUser\\My' -NotAfter (Get-Date).AddDays(1); " +
                "Write-Output $c.Thumbprint";
            string encoded = Convert.ToBase64String(System.Text.Encoding.Unicode.GetBytes(psScript));

            ProcessStartInfo psi = new ProcessStartInfo();
            psi.FileName = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.System), @"WindowsPowerShell\v1.0\powershell.exe");
            psi.Arguments = "-NoProfile -NonInteractive -EncodedCommand " + encoded;
            psi.UseShellExecute = false;
            psi.CreateNoWindow = true;
            psi.RedirectStandardOutput = true;
            psi.RedirectStandardError = true;

            string thumbprint;
            System.Text.StringBuilder errSb = new System.Text.StringBuilder();
            using (Process proc = Process.Start(psi))
            {
                proc.ErrorDataReceived += delegate(object s, DataReceivedEventArgs e)
                {
                    if (e.Data != null) errSb.AppendLine(e.Data);
                };
                proc.BeginErrorReadLine();
                thumbprint = proc.StandardOutput.ReadToEnd().Trim();
                if (!proc.WaitForExit(15000))
                {
                    try { proc.Kill(); } catch { }
                    throw new TimeoutException("创建临时测试证书超时");
                }
                if (proc.ExitCode != 0 || string.IsNullOrEmpty(thumbprint))
                {
                    throw new InvalidOperationException("创建临时测试证书失败 (exit=" + proc.ExitCode + "): " + errSb.ToString().Trim());
                }
            }

            X509Store store = new X509Store(StoreName.My, StoreLocation.CurrentUser);
            store.Open(OpenFlags.ReadOnly);
            try
            {
                X509Certificate2Collection found = store.Certificates.Find(X509FindType.FindByThumbprint, thumbprint, false);
                if (found.Count == 0)
                {
                    throw new InvalidOperationException("无法在 CurrentUser\\My 找到刚创建的临时测试证书: " + thumbprint);
                }
                return new EphemeralTestCertificate(found[0], IntPtr.Zero, null, thumbprint);
            }
            finally
            {
                store.Close();
            }
        }

        internal static void RemoveStoreCertQuietly(string thumbprint)
        {
            try
            {
                string ps = "Remove-Item -Path ('Cert:\\CurrentUser\\My\\' + '" + thumbprint + "') -Force -ErrorAction SilentlyContinue";
                string encoded = Convert.ToBase64String(System.Text.Encoding.Unicode.GetBytes(ps));
                ProcessStartInfo psi = new ProcessStartInfo();
                psi.FileName = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.System), @"WindowsPowerShell\v1.0\powershell.exe");
                psi.Arguments = "-NoProfile -NonInteractive -EncodedCommand " + encoded;
                psi.UseShellExecute = false;
                psi.CreateNoWindow = true;
                using (Process p = Process.Start(psi))
                {
                    p.WaitForExit(5000);
                }
            }
            catch
            {
            }
        }

        internal static void ReleaseCertContext(IntPtr ctx)
        {
            CertFreeCertificateContext(ctx);
        }

        private static SYSTEMTIME ToSystemTime(DateTime dt)
        {
            SYSTEMTIME st = new SYSTEMTIME();
            st.wYear = (ushort)dt.Year;
            st.wMonth = (ushort)dt.Month;
            st.wDayOfWeek = (ushort)dt.DayOfWeek;
            st.wDay = (ushort)dt.Day;
            st.wHour = (ushort)dt.Hour;
            st.wMinute = (ushort)dt.Minute;
            st.wSecond = (ushort)dt.Second;
            st.wMilliseconds = (ushort)dt.Millisecond;
            return st;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct CRYPTOAPI_BLOB
        {
            public uint cbData;
            public IntPtr pbData;
        }

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        private struct CRYPT_KEY_PROV_INFO
        {
            public string pwszContainerName;
            public string pwszProvName;
            public uint dwProvType;
            public uint dwFlags;
            public uint cProvParam;
            public IntPtr rgProvParam;
            public uint dwKeySpec;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct CRYPT_ALGORITHM_IDENTIFIER
        {
            public IntPtr pszObjId;
            public CRYPTOAPI_BLOB Parameters;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct SYSTEMTIME
        {
            public ushort wYear;
            public ushort wMonth;
            public ushort wDayOfWeek;
            public ushort wDay;
            public ushort wHour;
            public ushort wMinute;
            public ushort wSecond;
            public ushort wMilliseconds;
        }

        [DllImport("crypt32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern bool CertStrToNameW(
            uint dwCertEncodingType,
            string pszX500,
            uint dwStrType,
            IntPtr pvReserved,
            IntPtr pbEncoded,
            ref uint pcbEncoded,
            IntPtr ppszError);

        [DllImport("crypt32.dll", SetLastError = true)]
        private static extern IntPtr CertCreateSelfSignCertificate(
            IntPtr hCryptProvOrNCryptKey,
            ref CRYPTOAPI_BLOB pSubjectIssuerBlob,
            uint dwFlags,
            ref CRYPT_KEY_PROV_INFO pKeyProvInfo,
            ref CRYPT_ALGORITHM_IDENTIFIER pSignatureAlgorithm,
            ref SYSTEMTIME pStartTime,
            ref SYSTEMTIME pEndTime,
            IntPtr pExtensions);

        [DllImport("crypt32.dll", SetLastError = true)]
        private static extern bool CertFreeCertificateContext(IntPtr pCertContext);
    }
}
