"""Render the material presets, HDR lighting and pointer-driven tracers."""
from playwright.sync_api import sync_playwright
import os, shutil
with sync_playwright() as pw:
    b=pw.chromium.launch(executable_path=shutil.which("chromium"),headless=not os.getenv('DISPLAY'),args=['--enable-unsafe-swiftshader'])
    p=b.new_page(viewport={'width':960,'height':790})
    errors=[]
    def report(m):
        print(str(m)[:900],flush=True)
        errors.append(str(m))
    p.on('pageerror',report)
    p.on('console',lambda m:report(m.text) if m.type=='error' or 'GL_INVALID' in m.text else None)
    p.set_default_timeout(120000)
    p.goto('http://localhost:8000/',wait_until='domcontentloaded')
    p.evaluate("""()=>{
      hint.classList.add('gone');stillAir.checked=true;goalAngle=angle=.05;positionCamera();
      liquidControls.open=true;recordings.click();
      window.pickOption=(id,n)=>{let el=document.getElementById(id);el.value=n;el.dispatchEvent(new Event('change'))};
      pickOption('dressPreset',3);pickOption('stockPreset',5)
    }""")
    print('presets',p.evaluate('[FabricLiquid.config.dress.name,FabricLiquid.config.bend,optics.textile.value]'))
    assert p.evaluate('FabricLiquid.config.warp===3&&FabricLiquid.config.bend===2.7')
    hdr=b'#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y 4 +X 8\n'+bytes([2,2,0,8,136,112,136,128,136,145,136,128])*4
    p.set_input_files('#environmentFile',{'name':'light.hdr','mimeType':'application/octet-stream','buffer':hdr})
    p.wait_for_function("optics.probeLevels.value===3")
    p.evaluate("pickOption('stockPreset',4);pickOption('dressPreset',4)")
    p.wait_for_timeout(300)
    p.screenshot(path='/tmp/pile.png')
    p.evaluate("pickOption('stockPreset',0);pickOption('dressPreset',3)")
    # Project a point on the front of a shin.
    x,y=p.evaluate("""()=>{
      let l=legs[1],idx=Math.round(.44*l.V)*(l.U+1)+Math.floor(l.U*.5),r=canvas.getBoundingClientRect();
      const p=body.localToWorld(new THREE.Vector3().fromBufferAttribute(l.cloth.geometry.attributes.position,idx)).project(camera);
      return [r.left+(p.x+1)*r.width/2,r.top+(1-p.y)*r.height/2];
    }""")
    print('point',x,y)
    for i,kind in enumerate(['water','foam','slime','dry']):
        p.evaluate("pickOption('liquidMode','"+kind+"')")
        p.mouse.move(x,y+i*13);p.mouse.down()
        p.mouse.move(x+4,y+i*13+15,steps=2)
        p.wait_for_function("FabricLiquid.config.blower!==null" if kind=='dry' else "weather.stats()."+('threads' if kind=='slime' else kind)+">0")
        print(kind,p.evaluate('weather.stats()'))
        if kind=='foam':p.screenshot(path='/tmp/lab.png')
        p.mouse.up()
    p.evaluate('rain.click()')
    p.wait_for_function('weather.stats().columns>10')
    print('rain',p.evaluate('weather.stats()'))
    p.evaluate("resetEnvironment.click();rain.click();FabricLiquid.clear()")
    assert p.evaluate("!optics.probe.value&&weather.stats().water===0&&renderer.getContext().getError()===0")
    assert not errors
    print('Passed')
    b.close()
