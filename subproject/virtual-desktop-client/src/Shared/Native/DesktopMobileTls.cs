#if !ANDROID
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Security.Authentication;
using System.Security.Cryptography;
using Org.BouncyCastle.Asn1.X509;
using Org.BouncyCastle.Asn1.X9;
using Org.BouncyCastle.Crypto;
using Org.BouncyCastle.Crypto.Generators;
using Org.BouncyCastle.Crypto.Operators;
using Org.BouncyCastle.Crypto.Parameters;
using Org.BouncyCastle.Math;
using Org.BouncyCastle.Security;
using Org.BouncyCastle.Tls;
using Org.BouncyCastle.Tls.Crypto;
using Org.BouncyCastle.Tls.Crypto.Impl.BC;
using Org.BouncyCastle.X509;
using TlsCertificateChain=Org.BouncyCastle.Tls.Certificate;

namespace VirtualDesktopClient.Native;

// 手机直连不出示已有的账号证书。每个设备窗口各自持有临时密钥，不依赖系统证书库或私钥导出。
// 本类只选择库提供的双向 TLS 算法，证书签名和 TLS 记录均由 Bouncy Castle 处理。
internal sealed class DesktopMobileTls
{
    private sealed record Identity(AsymmetricKeyParameter Key,byte[] Certificate,string Pin);
    private readonly Lazy<Identity> identity=new(Create);
    private static Identity Create()
    {
        var random=new SecureRandom();
        var generator=new ECKeyPairGenerator();
        generator.Init(new ECKeyGenerationParameters(X9ObjectIdentifiers.Prime256v1,random));
        var pair=generator.GenerateKeyPair();
        var issuer=new X509Name("CN=vd-mobile-viewer");
        var cert=new X509V3CertificateGenerator();
        cert.SetSerialNumber(new BigInteger(128,random).Add(BigInteger.One));
        cert.SetIssuerDN(issuer);
        cert.SetSubjectDN(issuer);
        cert.SetNotBefore(DateTime.UtcNow.AddMinutes(-5));
        cert.SetNotAfter(DateTime.UtcNow.AddYears(1));
        cert.SetPublicKey(pair.Public);
        cert.AddExtension(X509Extensions.BasicConstraints,true,new BasicConstraints(false));
        cert.AddExtension(X509Extensions.KeyUsage,true,new KeyUsage(KeyUsage.DigitalSignature));
        byte[] der=cert.Generate(new Asn1SignatureFactory("SHA256WITHECDSA",pair.Private,random)).GetEncoded();
        return new(pair.Private,der,Convert.ToHexString(SHA256.HashData(der)));
    }

    private sealed class Client(Identity own,MobileLogin login,BcTlsCrypto crypto)
        :DefaultTlsClient(crypto),TlsAuthentication
    {
        private string? peer;
        private bool sent;
        protected override ProtocolVersion[] GetSupportedVersions()=>[ProtocolVersion.TLSv13,ProtocolVersion.TLSv12];
        protected override int[] GetSupportedCipherSuites()=>[
            CipherSuite.TLS_AES_128_GCM_SHA256,CipherSuite.TLS_AES_256_GCM_SHA384,
            CipherSuite.TLS_ECDHE_ECDSA_WITH_AES_128_GCM_SHA256,CipherSuite.TLS_ECDHE_ECDSA_WITH_AES_256_GCM_SHA384];
        public override TlsSession? GetSessionToResume()=>null;
        public override TlsAuthentication GetAuthentication()=>this;
        public void NotifyServerCertificate(TlsServerCertificate certificate)
        {
            if(certificate.Certificate.IsEmpty || peer!=null)throw new TlsFatalAlert(AlertDescription.bad_certificate);
            var der=certificate.Certificate.GetCertificateAt(0).GetEncoded();
            string pin=Convert.ToHexString(SHA256.HashData(der));
            var remote=new X509CertificateParser().ReadCertificate(der);
            if(!login.Allows(pin) || pin==own.Pin || !remote.IsValidNow)
                throw new TlsFatalAlert(AlertDescription.bad_certificate);
            peer=pin;
        }
        public TlsCredentials GetClientCredentials(CertificateRequest request)
        {
            var algorithm=SignatureAndHashAlgorithm.GetInstance(Org.BouncyCastle.Tls.HashAlgorithm.sha256,SignatureAlgorithm.ecdsa);
            if(sent || request.SupportedSignatureAlgorithms?.Contains(algorithm)!=true ||
               (request.CertificateTypes!=null && !request.CertificateTypes.Contains(ClientCertificateType.ecdsa_sign)))
                throw new TlsFatalAlert(AlertDescription.handshake_failure);
            TlsCertificate cert=crypto.CreateCertificate(own.Certificate);
            var chain=TlsUtilities.IsTlsV13(m_context)
                ?new TlsCertificateChain(request.GetCertificateRequestContext(),[new CertificateEntry(cert,null)])
                :new TlsCertificateChain([cert]);
            sent=true;
            return new BcDefaultTlsCredentialedSigner(new TlsCryptoParameters(m_context),crypto,own.Key,chain,algorithm);
        }
        internal string VerifiedPeer=>sent && peer!=null?peer:throw new AuthenticationException("手机未完成双向认证");
    }

    private (Stream Tls,string Own,string Peer) Handshake(TcpClient socket,MobileLogin login)
    {
        var own=identity.Value;
        var client=new Client(own,login,new BcTlsCrypto());
        var tls=new TlsClientProtocol(socket.GetStream());
        tls.Connect(client);
        return (tls.Stream,own.Pin,client.VerifiedPeer);
    }

    internal Task<NativeGatewaySession> Connect(IPEndPoint address,MobileLogin login,bool gateway,
        Action<string> report,CancellationToken token)
        =>NativeGatewaySession.ConnectMobile(address,gateway,(socket,cancel)=>
            MobileLanTransport.Desktop(socket,login,gateway,()=>Handshake(socket,login),cancel),report,token);
}

internal sealed partial class MobileLanTransport
{
    internal static async Task<MobileLanTransport> Desktop(TcpClient socket,MobileLogin login,bool gateway,
        Func<(Stream Tls,string Own,string Peer)> handshake,CancellationToken token)
    {
        socket.NoDelay=true;
        EnableKeepAlive(socket.Client);
        using var deadline=CancellationTokenSource.CreateLinkedTokenSource(token);
        deadline.CancelAfter(TimeSpan.FromSeconds(25));
        using var cancel=deadline.Token.Register(static s=>((TcpClient)s!).Dispose(),socket);
        Stream? tls=null;
        try
        {
            // 库的握手是阻塞操作，放到后台执行，取消通过关闭当前套接字生效。
            var result=await Task.Run(handshake,deadline.Token).ConfigureAwait(false);
            tls=result.Tls;
            return await Login(socket,tls,false,gateway,login,result.Own,result.Peer,deadline.Token).ConfigureAwait(false);
        }
        catch(Exception error)
        {
            socket.Dispose();
            try{tls?.Dispose();}
            catch(Exception e)when(e is IOException or SocketException or ObjectDisposedException){}
            token.ThrowIfCancellationRequested();
            if(deadline.IsCancellationRequested)throw new IOException("等待手机认证超时，请核对版本和共享状态后重试",error);
            if(tls==null)throw new AuthenticationException("手机未完成双向 TLS 认证，请检查对端版本、共享状态和设备时间",error);
            throw;
        }
    }
}
#endif
