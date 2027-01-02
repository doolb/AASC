"""本机一次性 RDP 测试服务。Unix 套接字和回环桥不会响应来自其他主机的连接。"""
from contextlib import contextmanager
from pathlib import Path
import hashlib,os,secrets,select,socket,ssl,subprocess as sp,threading,time

def build_nla(src,work):
    # 上游 Sample 固定关闭 NLA。仅在临时目录替换此处策略，使用专属的合成测试用户。
    sample=Path(src)/'server/Sample'
    (work/'test_icon.bmp').write_bytes((sample/'test_icon.bmp').read_bytes())
    body=(sample/'sfreerdp.c').read_text()
    old='if (!freerdp_settings_set_bool(settings, FreeRDP_NlaSecurity, FALSE))'
    assert body.count(old)==1
    body=body.replace(old,'if (!freerdp_settings_set_string(settings, FreeRDP_NtlmSamFile, "sample.sam")) goto fail;\n'+old.replace('FALSE','TRUE'))
    for field in ('RdpSecurity','TlsSecurity'):
        body=body.replace('FreeRDP_'+field+', TRUE','FreeRDP_'+field+', FALSE')
    # 兼容系统 libfreerdp-server 3.31 的调试日志接口。
    body=body.replace('freerdp_get_remote_settings(client->context)','client->context->settings')
    (work/'sample.c').write_text(body)
    sp.run(['gcc','-std=gnu11','-Wno-deprecated-declarations','-O1','-DSAMPLE_RESOURCE_ROOT="/usr/share"',
        '-I.',work/'sample.c','sf_ainput.c','sf_audin.c','sf_rdpsnd.c','sf_encomsp.c','-o',work/'sample',
        *sp.check_output(['pkg-config','--cflags','--libs','freerdp-server3','freerdp3','winpr3'],text=True).split(),
        '-lm'],cwd=sample,check=True)
    return work/'sample'

def certificate(d,env):
    sp.run(['openssl','req','-x509','-nodes','-newkey','rsa:2048','-keyout','server.key',
        '-out','server.crt','-days','1','-subj','/CN=localhost','-addext','subjectAltName=DNS:localhost'],
        env=env,cwd=d,check=True,stderr=sp.DEVNULL)
    return hashlib.sha256(ssl.PEM_cert_to_DER_cert((d/'server.crt').read_text())).hexdigest()

@contextmanager
def server(directory,env,sample=None):
    d=Path(directory)
    port=30000+secrets.randbelow(25000)
    path=d/f'tfreerdp-server.{port}'
    if sample:
        with (d/'sample.sam').open('wb') as users:
            # 固定的假用户只存在于当前 Unix 测试服务器，不接触系统用户库、Windows 域或任何已有密码。
            sp.run(['winpr-hash3','-u','vd-test','-p','vd-synthetic-sample','-f','sam'],stdout=users,check=True)
    with (d/'log').open('wb') as log:
        process=sp.Popen(['stdbuf','-oL','-eL',sample or 'sfreerdp-server3','--local-only',f'--port={port}'],
            env=dict(env,WLOG_LEVEL='DEBUG'),cwd=d,stdout=log,stderr=log)
        try:
            # 首次加载系统图形与音频库可能遇到冷缓存。只有出现本轮 Unix 套接字才允许发起登录。
            deadline=time.monotonic()+45
            while not path.is_socket():
                rc=process.poll()
                if rc is not None:raise RuntimeError(f'FreeRDP sample server 提前退出，状态 {rc}')
                if time.monotonic()>=deadline:raise TimeoutError('等待 FreeRDP sample server 的本机监听超时')
                time.sleep(.1)
            yield path
        finally:
            if process.poll() is None:
                process.terminate()
                try:process.wait(3)
                except sp.TimeoutExpired:process.kill();process.wait()

@contextmanager
def bridge(path):
    stopping=threading.Event()
    with socket.socket() as listener:
        listener.bind(('127.0.0.1',0));listener.listen(1);listener.settimeout(.3)
        def transfer():
            try:
                while not stopping.is_set():
                    try:client,_=listener.accept();break
                    except socket.timeout:continue
                else:return
                with client,socket.socket(socket.AF_UNIX) as host:
                    host.connect(str(path))
                    directions={client:host,host:client}
                    while not stopping.is_set() and directions:
                        for source in select.select(list(directions),[],[],.3)[0]:
                            data=source.recv(65536)
                            if data:directions[source].sendall(data)
                            else:directions.pop(source).shutdown(socket.SHUT_WR)
            except OSError:pass
        worker=threading.Thread(target=transfer,daemon=True)
        worker.start()
        try:yield listener.getsockname()[1]
        finally:stopping.set();worker.join(2)
