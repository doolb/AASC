"""Inspect the cuff mesh and its actual shadow while holding a mid-roll pose."""
from playwright.sync_api import sync_playwright
import os, shutil, sys
model=sys.argv[1] if len(sys.argv)>1 else "pmx"
with sync_playwright() as pw:
    b=pw.chromium.launch(executable_path=shutil.which('chromium'),headless=not os.getenv('DISPLAY'),args=['--enable-unsafe-swiftshader'])
    p=b.new_page(viewport={'width':850,'height':730})
    errors=[]
    p.on('pageerror',lambda e:errors.append(str(e)))
    p.on('console',lambda m:errors.append(m.text) if m.type=='error' else None)
    p.set_default_timeout(210000)
    p.add_init_script("""const nativeFrame=window.requestAnimationFrame.bind(window);
      window.requestAnimationFrame=f=>nativeFrame(t=>{if(!window.paused||f.name!=='animate')f(t)})""")
    p.goto('http://localhost:8000/?model='+model+'&view=lower',wait_until='domcontentloaded')
    print('loaded',errors,flush=True)
    state=p.evaluate("""()=>{
      window.paused=true;hint.classList.add('gone');
      sockCut.value='.72';sockCut.dispatchEvent(new Event('change'));
      wear.click();const stamp=performance.now()+2260;weather.stepSocks(stamp);
      for(let i=0;i<90;i++)stepTissue(1/90);
      weather.stepSocks(stamp);
      goalAngle=angle=.18;zoomFactor=2.85;cameraFocus.y=FabricLiquid.config.cuffV*torsoHeight;updateLens();positionCamera();
      body.updateMatrixWorld(true);yarnShadows();renderFrame();
      return legs.map(l=>[l.cuffMesh.visible,l.rollCaster.visible,l.rollCaster.geometry===l.cuffMesh.geometry,
         l.cuffMesh.geometry.attributes.position.array.every(Number.isFinite),l.cuffMesh.material.uniforms.winding.value])
    }""")
    print(state,errors,flush=True)
    assert all(all(row[:4]) and row[4]>1 for row in state)
    import base64
    for name,action in [('roll',''),('white','pearlLook.click()')]:
        data=p.evaluate("()=>{"+action+";yarnShadows();renderFrame();return canvas.toDataURL()}")
        with open('/tmp/'+model+'-'+name+'-detail.png','wb') as f:f.write(base64.b64decode(data.split(',')[1]))
    assert not errors,errors
    b.close()
    print('Passed')
