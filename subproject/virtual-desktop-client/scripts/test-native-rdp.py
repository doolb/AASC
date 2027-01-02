#!/usr/bin/env python3
"""默认测 RDP 直连和本机回环上的授权网关。可选择验证 Windows x64 构建和 NLA 测试服务。"""
import os, secrets, subprocess as sp, sys, tempfile
from contextlib import ExitStack
from pathlib import Path
sys.dont_write_bytecode=True
from native_gateway_test import base,client_dll,gateway
from native_rdp_fixture import server,bridge,certificate,build_nla

def test():
    windows=os.environ.get('VD_TEST_WINE_CLIENT')
    source=os.environ.get('VD_TEST_FREERDP_SOURCE')
    with tempfile.TemporaryDirectory(prefix='vd-rdp-',dir=base.parents[1]/'tmp/ai') as work:
        d=Path(work)
        env=dict(os.environ,HOME=work,TMPDIR=work,XDG_CONFIG_HOME=work,XDG_CACHE_HOME=work,LD_LIBRARY_PATH=work)
        # 禁止示例服务器和本地客户端读取系统域的 Kerberos 配置或凭据。
        (d/'krb5.conf').write_text('[libdefaults]\n default_realm = VD.INVALID\n dns_lookup_kdc = false\n dns_lookup_realm = false\n')
        env.update(KRB5_CONFIG=str(d/'krb5.conf'),KRB5CCNAME='MEMORY:vd-local-test')
        if not windows:
            sp.run(['gcc','-std=gnu11','-Wall','-Wextra','-Werror','-Wno-deprecated-declarations',
                    '-fPIC','-shared','-O2',base/'tools/NativeRdp/vd_rdp.c','-o',d/'libvd_rdp.so',
                    *sp.check_output(['pkg-config','--cflags','--libs','freerdp3','winpr3'],text=True).split()],
                   check=True,env=env)
        pin=certificate(d,env)
        sample=build_nla(source,d) if source else None
        cases=[(pin,'tls','success'),('0'*64,'tls','mismatch'),('','tls','unknown'),(pin,'nla','require-nla')]
        if sample:cases.append((pin,'nla','login'))
        if not windows:cases.append((pin,'tls','gateway'))
        selected=os.environ.get('VD_TEST_RDP_CASE')
        if selected:cases=[item for item in cases if item[2] in selected.split(',')]
        assert cases,'未选择可用的 RDP 验收用例'
        for expect, mode, case in cases:
            nla=case=='login'
            e=dict(env,VD_TEST_PASSWORD='vd-synthetic-sample' if nla else secrets.token_hex(8))
            with ExitStack() as stack:
                path=stack.enter_context(server(d,e,sample if nla else None))
                if windows or case=='gateway':
                    port=stack.enter_context(bridge(path))
                    path=str(port)
                    if not windows:e,_=stack.enter_context(gateway(e,'rdp',port))
                command=['wine',windows] if windows else ['dotnet',client_dll]
                # Wine 的服务进程可在客户端退出后继续持有标准输出，避免对管道的 EOF 无限制等待。
                with tempfile.TemporaryFile(dir=work) as trace:
                    r=sp.run([*command,'rdp',path,expect,mode],check=False,timeout=120 if windows else 95,
                        stdout=trace,stderr=sp.STDOUT,env=e,cwd=work)
                    trace.seek(0)
                    r.stdout=trace.read(131072).decode('utf-8','replace')
                logs=(d/'log').read_text(errors='replace')
                if case in ('success','login','gateway'):
                    assert r.returncode==0 and 'done ' in r.stdout and 'frame 1 800x600' in r.stdout,(r.returncode,r.stdout[-1200:])
                    assert 'pos:45,55' in logs and 'code:0x001E' in logs,'服务端没有收到预期的鼠标和按键'
                else:
                    assert r.returncode==1 and 'failed ' in r.stdout and 'frame ' not in r.stdout,r.stdout[-700:]
                    if case=='mismatch':assert '指纹不符' in r.stdout or (windows and 'certificate=64' in r.stdout),r.stdout[-700:]
                    if case=='unknown':assert '未受信任' in r.stdout or (windows and 'certificate=64' in r.stdout),r.stdout[-700:]
                print('PASS RDP',case,flush=True)

if __name__=='__main__':test()
