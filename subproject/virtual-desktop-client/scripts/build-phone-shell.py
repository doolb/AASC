#!/usr/bin/env python3
"""构建只用于机主主动启动的本机 Shell 引导。"""
import hashlib,os,shutil,subprocess as sp,tempfile
from pathlib import Path

base=Path(__file__).resolve().parents[1]
sdk=Path(os.environ.get('ANDROID_HOME','/opt/android-sdk'))
jar=sdk/'platforms/android-34/android.jar'
d8=sdk/'build-tools/36.0.0/d8'
def compile_dex(source,target):
    scratch=base.parents[1]/'tmp/ai'
    scratch.mkdir(parents=True,exist_ok=True)
    with tempfile.TemporaryDirectory(dir=scratch,prefix='vd-phone-') as folder:
        env=dict(os.environ,TMPDIR=folder,JAVA_TOOL_OPTIONS='-Xmx384m -XX:ActiveProcessorCount=2 -Djava.io.tmpdir='+folder)
        sp.run(['javac','--release','8','-g:none','-d',folder,'-cp',jar,source],env=env,check=True,timeout=120)
        files=sorted(Path(folder).rglob('*.class'))
        sp.run([d8,'--min-api','28','--release','--lib',jar,'--output',folder,*files],env=env,check=True,timeout=150)
        target.parent.mkdir(exist_ok=True,parents=True)
        shutil.copyfile(Path(folder)/'classes.dex',target)
        print(hashlib.sha256(target.read_bytes()).hexdigest(),target.name)
if __name__=='__main__':
    compile_dex(base/'tools/PhoneShell/MobileSource.java',base/'artifacts/phone-shell/VD.PhoneShell.dex')
