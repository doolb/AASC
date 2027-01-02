"""只向专用验收包临时回环映射传送字节。私网端点位于没有真实网卡的独立网络中。"""
import os,re,secrets,select,socket,subprocess as sp,sys,threading,time
from pathlib import Path

def run(adb,serial,channel,receive,*,window=False):
    code=secrets.token_hex(16)
    channel.sendall(b'cross '+code.encode('ascii')+b'\n')
    match=re.fullmatch(r'phone ready (\d{1,5})',receive())
    if not match or not 1024<=int(match[1])<=65535:raise RuntimeError('手机专用服务未就绪')
    remote='tcp:'+match[1]
    local=adb('forward','tcp:0',remote)
    if not local.isdecimal():raise RuntimeError('专用回环通道创建失败')
    try:
        # 子进程的网络与宿主分开。只有通过本次进程继承的 Unix socket 才能取到本次映射。
        parent,child=socket.socketpair()
        with parent,child:
            with sp.Popen(['unshare','--user','--map-root-user','--net','--',sys.executable,'-B',
                           Path(__file__).resolve(),str(child.fileno())],pass_fds=(child.fileno(),),
                           env=dict(os.environ,VD_TEST_PHONE_CODE=code,VD_TEST_PHONE_WINDOW="1" if window else "0")) as process:
                child.close()
                parent.settimeout(130)
                try:
                    for _ in range(6):
                        request=parent.recv(1)
                        if not request:break
                        if request!=b'C':raise RuntimeError('专用测试请求无效')
                        with socket.create_connection(('127.0.0.1',int(local)),timeout=15) as connection:
                            socket.send_fds(parent,[b'D'],[connection.fileno()])
                    if process.wait(timeout=125):raise RuntimeError('桌面连接真机专用通道失败')
                finally:
                    if process.poll() is None:process.kill()
        result=receive()
        if result!='cross ok':raise RuntimeError('手机未确认关闭 '+result[:120])
    finally:
        if any(r.split()==[serial,'tcp:'+local,remote] for r in adb('forward','--list').splitlines()):
            adb('forward','--remove','tcp:'+local)

def pump(left,right):
    with left,right:
        left.settimeout(25);right.settimeout(25)
        try:
            while True:
                ready=select.select([left,right],[],[],50)[0]
                if not ready:return
                for src in ready:
                    data=src.recv(65536)
                    if not data:return
                    (left if src==right else right).sendall(data)
        except OSError:return

def isolated(fd):
    if os.geteuid()!=0 or [n for i,n in socket.if_nameindex()]!=['lo']:
        raise RuntimeError('缺少隔离网络')
    def ip(*args):sp.run(['ip',*args],check=True)
    ip('link','set','lo','up')
    host,client='192.168.226.10','192.168.226.11'
    for addr in (host,client):ip('address','add',addr+'/32','dev','lo')
    ip('route','replace','local',host+'/32','dev','lo','table','local','src',client)
    with socket.socket(fileno=fd) as parent,socket.socket() as listener:
        listener.bind((host,0));listener.listen(2);listener.settimeout(.3)
        env=dict(os.environ,VD_TEST_PHONE_PORT=str(listener.getsockname()[1]))
        exe=Path(__file__).resolve().parents[1]/'tests/NativeDesktopSmoke/bin/Debug/net10.0/NativeDesktopSmoke.dll'
        if env.get('VD_TEST_PHONE_WINDOW')=='1':
            app=Path(env['VD_TEST_WPF_EXE']).resolve()
            if app.name!='DesktopWindowSmoke.exe' or not app.is_file():raise RuntimeError('缺少独立的 WPF 窗口验收程序')
            cmd=[sys.executable,'-Bu',Path(__file__).with_name('test-native-window.py'),app,'cross']
        else:cmd=['dotnet',exe,'phone-cross']
        with sp.Popen(cmd,env=env) as process:
            try:
                end=time.monotonic()+115
                while process.poll() is None:
                    if time.monotonic()>end:raise TimeoutError('手机专用页测试超时')
                    try:request,source=listener.accept()
                    except TimeoutError:continue
                    if source[0]!=client:raise RuntimeError('客户端地址错误')
                    parent.sendall(b'C')
                    data,fds,*_=socket.recv_fds(parent,1,1)
                    if data!=b'D' or len(fds)!=1:raise RuntimeError('专用通道错误')
                    threading.Thread(target=pump,args=(request,socket.socket(fileno=fds[0])),daemon=True).start()
                return process.returncode
            finally:
                if process.poll() is None:process.kill()

if __name__=='__main__':sys.exit(isolated(int(sys.argv[1])))
