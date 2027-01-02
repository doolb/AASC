"""临时双向 TLS 网关。只绑定本机回环，凭据和策略只在独立测试目录里存活。"""
from contextlib import contextmanager
from pathlib import Path
import hashlib, json, os, secrets, socket, ssl, subprocess as sp, sys, tempfile, threading, time

base=Path(__file__).resolve().parents[1]
gateway_dll=base.parent/'virtual-desktop-streamer/tools/BrowserMedia/bin/Release/net10.0/BrowserMedia.dll'
client_dll=base/'tests/NativeDesktopSmoke/bin/Debug/net10.0/NativeDesktopSmoke.dll'

def identity(d,env,name,san="IP:127.0.0.1",days=1):
    sp.run(['openssl','req','-x509','-nodes','-newkey','rsa:2048','-keyout',name+'.key',
            '-out',name+'.crt','-days',str(days),'-subj','/CN='+name,'-addext','subjectAltName='+san],
            cwd=d,env=env,check=True,stderr=sp.DEVNULL)
    sp.run(['openssl','pkcs12','-export','-inkey',name+'.key','-in',name+'.crt',
            '-out',name+'.pfx','-passout','env:VD_TEST_PASSPHRASE'],cwd=d,env=env,check=True)
    return hashlib.sha256(ssl.PEM_cert_to_DER_cert((d/(name+'.crt')).read_text())).hexdigest()

@contextmanager
def gateway(env,protocol,port=0,extra=None,device=None,deny=False):
    with tempfile.TemporaryDirectory(prefix='vd-native-gw-',dir=base.parents[1]/'tmp/ai') as work:
        d=Path(work)
        e=dict(env,VD_TEST_PASSPHRASE=secrets.token_hex(16),VD_TEST_CERT=str(d/'client.pfx'))
        e['VD_TEST_PIN']=identity(d,e,'host')
        client=identity(d,e,'client')
        (d/'secret').write_text(e['VD_TEST_PASSPHRASE'])
        policy=d/'targets.json'
        with socket.socket() as temp:
            temp.bind(('127.0.0.1',0))
            e['VD_TEST_GW']=str(temp.getsockname()[1])
        config=dict(extra or {})
        endpoint=device or dict(address='127.0.0.1',port=port)
        config['targets']=[dict(id='desktop',name='已授权',protocol=protocol,controllers=['9'*64 if deny else client],**endpoint),
            dict(id='hidden',name='不可见',protocol='vnc',controllers=['8'*64],address='127.0.0.1',port=5998)]
        policy.write_text(json.dumps(config))
        with (d/'log').open('wb') as log:
            p=sp.Popen(['dotnet',gateway_dll,'--native-gateway','127.0.0.1',e['VD_TEST_GW'],
                d/'host.pfx',d/'secret',client,policy],cwd=d,env=env,stdout=log,stderr=log)
            try:
                for _ in range(160):
                    if p.poll()!=None:raise RuntimeError('gateway start '+(d/'log').read_text()[-220:])
                    if 'gateway.listening' in (d/'log').read_text():break
                    time.sleep(.1)
                else:raise TimeoutError('gateway start')
                yield e,policy
            finally:
                if p.poll() is None:
                    p.terminate()
                    try:p.wait(5)
                    except sp.TimeoutExpired:p.kill();p.wait()

def run(case,env):
    sp.run(['dotnet',client_dll,'gateway',case],env=env,check=True,timeout=950 if case=='phone-switch' else 90)

def test():
    with socket.socket() as echo:
        echo.bind(('127.0.0.1',0))
        echo.listen()
        port=echo.getsockname()[1]
        with gateway(os.environ,'vnc',port,deny=True) as (env,policy):run('unauthorized',env)
        with gateway(os.environ,'vnc',port) as (env,policy):
            run('deny',env)
            def serve():
                with echo.accept()[0] as sock:
                    data=sock.recv(1024)
                    sock.sendall(data)
                    time.sleep(.4)
                    policy.write_text('{}')
            t=threading.Thread(target=serve,daemon=True)
            t.start()
            run('revoke',env)
            t.join(4)
            assert not t.is_alive()

if __name__=='__main__':test()
