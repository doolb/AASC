#!/usr/bin/env python3
"""只管理临时回环服务。带 VD_TEST_LINUX_HOST 时一并验证无 X11 的宿主入口。"""
from pathlib import Path
import os,re,secrets,socket,subprocess as sp,sys,tempfile,threading,time
sys.dont_write_bytecode=True
from native_gateway_test import base,gateway_dll,identity,run

def test():
    linux=os.environ.get('VD_TEST_LINUX_HOST')
    command=([linux] if linux else ['dotnet',gateway_dll])+['--native']
    with tempfile.TemporaryDirectory(prefix='vd-admin-',dir=base.parents[1]/'tmp/ai') as work,socket.socket() as echo:
        d=Path(work)
        folder=d/'native'
        env=dict(os.environ,TMPDIR=work,VD_TEST_PASSPHRASE=secrets.token_hex(16),VD_TEST_CERT=str(d/'client.pfx'))
        env.pop('DISPLAY',None);env.pop('VD_ACCOUNT',None)
        client=identity(d,env,'client')
        def admin(action,*args,ok=True):
            job=sp.run([*command,action,folder,*args],env=env,timeout=45,text=True,stdout=sp.PIPE,stderr=sp.STDOUT)
            assert (job.returncode==0)==ok,(action,job.returncode,job.stdout[-260:])
            return job.stdout
        output=admin('init')
        env['VD_TEST_PIN']=re.search('[0-9A-F]{64}',output)[0]
        admin('init',ok=False)
        assert env['VD_TEST_PIN'] in admin('pin')
        for file in ('host.pfx','host.pass','targets.json'):
            assert (folder/file).stat().st_mode&0o077==0
        echo.bind(('127.0.0.1',0));echo.listen(1);echo.settimeout(45)
        args=['desktop','已授权','vnc']
        admin('add',*args,'127.0.0.1',str(echo.getsockname()[1]))
        admin('add','blocked','调试服务','rdp','127.0.0.1','5037',ok=False)
        admin('add','public','公网目标','vnc','203.0.113.1','5900',ok=False)
        admin('allow','desktop','not-a-pin',ok=False)
        # 伪设备只返回合成显示元数据。检查整个登记过程没有采集、控制和序列号泄漏。
        env.update(VD_FAKE=work,VD_SC_CASE='inspect',VD_API='28',VD_FOCUS='2')
        fake=base/'tests/NativeDesktopSmoke/fake-adb.py'
        stub=d/'stub'
        stub.write_bytes(b'fixture')
        admin('add','phone','测试屏幕','scrcpy','fake-device',fake,stub,'phone,dex','mouse,preview')
        topology=admin('inspect','phone')
        assert all(word in topology for word in ['DeX','1920×1080','view,uhid','2220×1080']),topology
        assert 'fake-device' not in topology and 'synthetic-id' not in topology
        assert not (d/'events').exists() and not list(d.glob('mapping-*'))
        admin('remove','phone')
        admin('remove','phone',ok=False)
        assert 'fake-device' not in (folder/'targets.json').read_text() and '测试屏幕' not in admin('list')
        print('PASS local pin / metadata-only inspection / removal',flush=True)
        assert '已授权 0' in admin('list')
        admin('allow','desktop',client)
        assert '已授权 1' in admin('list')
        print('PASS local enrollment and validation',flush=True)
        with socket.socket() as port:
            port.bind(('127.0.0.1',0));env['VD_TEST_GW']=str(port.getsockname()[1])
        with (d/'gateway.log').open('wb') as log:
            p=sp.Popen([*command,'run',folder,'127.0.0.1',env['VD_TEST_GW']],env=env,stdout=log,stderr=log)
            try:
                for _ in range(220):
                    assert p.poll() is None,'网关启动失败'
                    if 'gateway.listening' in (d/'gateway.log').read_text():break
                    time.sleep(.1)
                else:raise TimeoutError('网关启动超时')
                stopped=threading.Event()
                def serve():
                    with echo.accept()[0] as channel:
                        channel.settimeout(12)
                        assert channel.recv(3,socket.MSG_WAITALL)==bytes([1,7,3])
                        channel.sendall(bytes([1,7,3]))
                        result=admin('list')
                        session=re.search('共享 ([a-f0-9]{32}) ',result)[1]
                        admin('stop',session)
                        assert not channel.recv(1)
                        stopped.set()
                worker=threading.Thread(target=serve,daemon=True);worker.start()
                run('revoke',env)
                worker.join(8)
                assert stopped.is_set() and '共享 ' not in admin('list')
                admin('revoke','desktop',client)
                run('unauthorized',env)
                print('PASS session list, local stop and controller revocation',flush=True)
            finally:
                if p.poll()==None:
                    p.terminate()
                    p.wait(12)
    print('PASS private admin',flush=True)

if __name__=='__main__':test()
