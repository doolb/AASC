"""Local PMX, IK, fitted layer and synthetic VMD smoke test."""
from playwright.sync_api import sync_playwright
import os, shutil, struct, pathlib
with sync_playwright() as pw:
    b=pw.chromium.launch(executable_path=shutil.which('chromium'),headless=not os.getenv('DISPLAY'),args=['--enable-unsafe-swiftshader'])
    p=b.new_page(viewport={'width':1140,'height':880})
    p.set_default_timeout(90000)
    errors=[]
    def report(t):
        print(t,flush=True)
        errors.append(t)
    p.on('pageerror',lambda e:report(str(e)))
    p.on('console',lambda m:report(m.text[:800]) if m.type=='error' else None)
    p.goto('http://localhost:8000/www.bilibilitoy.com/toy/tangxintang11/63138007612416-v84983/rig.html')
    p.wait_for_function("document.querySelector('#joint').options.length===417")
    print(p.inner_text('aside')[:140])
    p.click('#fit')
    assert p.evaluate('rig.shell.skeleton===rig.mesh.skeleton&&rig.shell.geometry.index.count===70443')
    p.screenshot(path='/tmp/rig.png')
    for kind in ('cloth','hair','volume'):
        p.select_option('#sample',kind)
        p.wait_for_timeout(250)
        assert p.evaluate('rig.sample.solver.position.every(Number.isFinite)')
        print(kind,p.evaluate('rig.sample.solver.edges.length'))
    p.select_option('#sample','')
    p.click('#ik')
    js='rig.mesh.skeleton.bones[+joint.value].getWorldPosition(new THREE.Vector3()).toArray()'
    a=p.evaluate(js)
    p.mouse.move(710,450);p.mouse.down();p.mouse.move(735,420,steps=3);p.mouse.up()
    assert a!=p.evaluate(js)
    p.click('#reset')
    def key(f,x):
        return struct.pack('<15sI7f64x','センター'.encode('shift_jis'),f,x,0,0,0,0,0,1)
    vmd=struct.pack('<30s20xI',b'Vocaloid Motion Data 0002',2)+key(0,0)+key(30,1)+bytes(8)
    p.set_input_files('#motion',{'name':'motion.vmd','mimeType':'application/octet-stream','buffer':vmd})
    p.wait_for_function('rig.tracks.length===1')
    x=p.evaluate('rig.mesh.skeleton.bones[2].position.x')
    p.evaluate("timeline.value=15;timeline.dispatchEvent(new Event('input'))")
    assert abs(p.evaluate('rig.mesh.skeleton.bones[2].position.x')-x-.5)<1e-5
    p.click('#play');p.wait_for_timeout(400);p.click('#play')
    print(p.inner_text('#status'))
    p.set_input_files('#files',str(next(pathlib.Path('site').rglob('*.pmx')).resolve()))
    p.wait_for_function('rig.tracks.length===0&&!rig.shell')
    assert not errors
    print('Passed')
    b.close()
