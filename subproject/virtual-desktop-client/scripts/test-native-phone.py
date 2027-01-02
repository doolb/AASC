#!/usr/bin/env python3
"""默认只访问临时模拟设备。--inspect 仅读已授权设备的屏幕元数据，--view-dual 执行显式的只读双屏验收。"""
import hashlib, os, re, shutil, subprocess as sp, sys, tempfile, time
from pathlib import Path
sys.dont_write_bytecode=True
from native_gateway_test import gateway,run,base

def config(adb,server,serial,device,control):
    return (dict(adb=str(adb),server=str(server),serverSha256=hashlib.sha256(server.read_bytes()).hexdigest()),
        dict(serial=serial,deviceSha256=hashlib.sha256(device).hexdigest(),screens=['phone','dex','external'],
            sdk=control,mouse=control,dexMouse=control,keyboard=control,preview=True,audio=control))

def live(op,serial):
    adb=shutil.which('adb')
    server=Path(os.environ.get('SCRCPY_SERVER_PATH','/usr/share/scrcpy/scrcpy-server'))
    identity=sp.check_output([adb,'-s',serial,'shell','getprop','ro.serialno'],timeout=8).strip()
    assert identity and identity!=b'unknown'
    settings,phone=config(adb,server,serial,identity,False)
    env=dict(os.environ,VD_TEST_READONLY='1')
    with gateway(env,'scrcpy',extra=settings,device=phone) as (e,_):
        run('screens' if op=='--inspect' else 'phone-view',e)
        time.sleep(2)

def simulate(case):
    with tempfile.TemporaryDirectory(prefix='vd-sc-',dir=base.parents[1]/'tmp/ai') as work:
        d=Path(work)
        server=d/'server'
        server.write_bytes(b'fixture')
        adb=base/'tests/NativeDesktopSmoke/fake-adb.py'
        env=dict(os.environ,VD_FAKE=work,VD_SC_CASE=case,VD_API='31' if case in ('phone-sdk','phone-rotate','phone-switch','phone-uhid-keyboard','phone-lost-focus') else '28')
        frames=[(0,'444x216'),(2,'384x216')]
        if case=='phone-rotate':frames.append(('portrait','216x444'))
        for screen,size in frames:
            data=sp.check_output(['ffmpeg','-loglevel','error','-nostdin','-f','lavfi','-i',
                'testsrc2=size='+size+':rate=1','-frames:v','1','-c:v','libx264','-threads','1',
                '-preset','ultrafast','-tune','zerolatency','-f','h264','pipe:1'])
            i=re.search(b'\x00\x00(?:\x00)?\x01[\x25\x45\x65]',data).start()
            (d/f'{screen}.sps').write_bytes(data[:i])
            (d/f'{screen}.idr').write_bytes(data[i:])
        settings,phone=config(adb,server,'fake-device',b'synthetic-id',True)
        if case=='phone-uhid':env.update(VD_FAKE_RETRY='1')
        if case in ('phone-uhid-keyboard','phone-lost-focus'):
            env.update(VD_FOCUS='2')
            phone.update(uhidKeyboard=True)
        if case in ('phone-dex-keys','phone-uhid-dex'):
            env.update(VD_FOCUS='2')
            phone.update(dexKeyboard=True,uhidKeyboard=True)
        with gateway(env,'scrcpy',extra=settings,device=phone) as (e,_):
            try:
                run('phone-view' if case=='phone-slow-release' else case,e)
            except sp.CalledProcessError:
                # 只统计本夹具的资源，帮助区分握手超时与进程、文件或映射残留。不要记录地址或凭据。
                print('cleanup state',case,{key:len(list(d.glob(key))) for key in
                    ('mapping-*','early-*','*.jar','*.dex','active-*')},flush=True)
                raise
            if case=='screens':return
            for _ in range(120):
                if not list(d.glob('mapping-*')) and not list(d.glob('*.jar')) and not list(d.glob('*.dex')):break
                time.sleep(.1)
            else:
                remaining=[p.name for pattern in ('mapping-*','*.jar','*.dex') for p in d.glob(pattern)]
                raise RuntimeError('upstream cleanup '+','.join(remaining))
            assert not (d/'wrong-target').exists()
            if case=='phone-slow-release':
                assert int((d/'list-count').read_text())>=6
                assert len(list(d.glob('early-*')))==2 and not list(d.glob('active-*'))
                print('PASS closed both listeners while connected despite slow ADB retries',flush=True)
            if case=='phone-uhid':
                assert all((d/('interrupted-'+name)).is_file() for name in ('list','remove','files'))
                print('PASS recovered ADB listing, unbind and deletion after temporary failures',flush=True)
        entries=(d/'events').read_text().splitlines()
        starts=[x for x in entries if x.startswith('start ')]
        if case=='phone-switch':
            assert len(starts)==40 and len(set(s.split()[-1] for s in starts))==40,starts
            assert [s.split()[1] for s in starts[::2]]==['0','2']*10
            print('PASS 20 alternating displays, 40 unique encoders',flush=True)
            return
        assert len(starts)==2 and starts[0].split()[-1]!=starts[1].split()[-1],entries
        assert starts[1].split()[2:4]==['false','false'],entries
        assert 'invalid' not in entries and all('180 180' not in x for x in entries),entries
        if case=='phone-sdk':
            assert 'touch 0 20 50' in entries and 'touch 2 30 50' in entries and 'touch 1 30 50' in entries,entries
            assert 'scroll' in entries and 'key 0 29' in entries and 'key 1 29' in entries,entries
        if case=='phone-rotate':
            assert 'touch 0 20 50' in entries and 'touch 1 20 50' in entries,entries
            assert 'portrait 0 15 338' in entries and 'portrait 1 15 338' in entries,entries
            assert not any('77 77' in x for x in entries),entries
        if case=='phone-lost-focus':
            assert 'keyboard create' in entries and 'keyboard destroy' in entries,entries
            keys=[s for s in entries if s.startswith('keyboard ') and s[9].isdigit()]
            assert keys==['keyboard 0 0 4 0 0 0 0 0','keyboard 0 0 0 0 0 0 0 0'],entries
        elif case=='phone-uhid-keyboard':
            assert 'keyboard create' in entries and 'keyboard destroy' in entries,entries
            assert 'keyboard 2 0 4 0 0 0 0 0' in entries and 'keyboard 0 0 0 0 0 0 0 0' in entries,entries
        else:assert 'keyboard create' not in entries,entries
        if case in ('phone-dex-keys','phone-uhid-dex'):
            keys=['0 59','0 29','1 29','1 59'] if case=='phone-uhid-dex' else ['0 29','1 29']
            assert [e[8:] for e in entries if e.startswith('samsung ')]==['open',*keys,'closed'],entries
        else:assert not any(e.startswith('samsung ') for e in entries),entries
        if case in ('phone-uhid','phone-uhid-keyboard','phone-uhid-dex'):
            reports=[list(map(int,e.split()[1:])) for e in entries if re.match('mouse [0-9]',e)]
            assert 'mouse create' in entries and 'mouse destroy' in entries,entries
            assert sum(r[1] for r in reports)==301 and sum(r[2] for r in reports)==-130,entries
            assert all(r[0]==r[3]==0 for r in reports[:3]) and [2,0,0,1,0] in reports,entries
        if case in ('phone-dex','phone-dex-keys'):
            assert 'dex tap 100 250' in entries and starts[0].split()[2]=='false',entries
        if case=='phone-view':assert len(entries)==2 and starts[0].split()[2]=='false',entries
        print('PASS input and cleanup',case,flush=True)

if len(sys.argv)==3 and sys.argv[1] in ('--inspect','--view-dual'):live(*sys.argv[1:])
else:
    defaults=['screens','phone-view','phone-sdk','phone-uhid','phone-uhid-keyboard','phone-dex',
        'phone-rotate','phone-lost-focus','phone-preview-off','phone-route']
    if (base.parent/'virtual-desktop-streamer/artifacts/dex-keyboard/VD.DexKeyboard.dex').is_file():
        defaults+=['phone-dex-keys','phone-uhid-dex']
    elif not sys.argv[1:]:print('没有构建 DeX 键盘组件，跳过两个定屏键盘用例')
    for case in sys.argv[1:] or defaults:simulate(case)
