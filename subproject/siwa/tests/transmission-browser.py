"""Exercise the live cloth, then compare exactly the same pose with different optical settings."""
from playwright.sync_api import sync_playwright
import os, shutil
with sync_playwright() as pw:
    browser=pw.chromium.launch(executable_path=shutil.which('chromium'),headless=not os.getenv('DISPLAY'),args=['--enable-unsafe-swiftshader'])
    page=browser.new_page(viewport={'width':850,'height':730})
    page.set_default_timeout(180000)
    errors=[]
    page.on('pageerror',lambda e:errors.append(str(e)))
    page.on('console',lambda m:errors.append(m.text) if m.type=='error' else None)
    page.add_init_script("""const nativeFrame=window.requestAnimationFrame.bind(window);
      window.requestAnimationFrame=f=>nativeFrame(t=>{if(!window.pauseCloth||f.name!=='animate')f(t)})""")
    page.goto('http://localhost:8000/?model=pmx&view=lower',wait_until='domcontentloaded')
    print('Loaded',errors)
    page.evaluate("""()=>{hint.classList.add('gone');stillAir.checked=true;goalAngle=angle=0;positionCamera()}""")
    page.mouse.move(377,391)
    page.mouse.down()
    page.mouse.move(325,391,steps=3)
    page.wait_for_timeout(600)
    print(page.evaluate("()=>[!!grab,grab?.held,legs.map(l=>Math.max(...l.cloth.geometry.attributes.lift.array))]"),errors)
    page.evaluate("window.pauseCloth=true")
    def frame(lift,strain,alpha=-1):
        return page.evaluate("""([lift,strain,alpha])=>{
          for(const [id,value] of Object.entries({liftGain:lift,strainGain:strain})){
           const input=document.getElementById(id);input.value=value;input.dispatchEvent(new Event('input'));
          }
          dynamicManual.checked=true;dynamicManual.dispatchEvent(new Event('input'));
          for(const l of legs)l.uniforms.sockAlpha.value=alpha;
          yarnShadows();renderFrame();
          return renderer.domElement.toDataURL();
        }""",[lift,strain,alpha])
    import base64
    for name,lift,strain in [('dense',90,0),('thin',-90,0),('stretch',90,150)]:
        data=frame(lift,strain)
        with open('/tmp/lift-'+name+'.png','wb') as f:f.write(base64.b64decode(data.split(',')[1]))
        if name=='dense':base=data
        else:assert base!=data
    assert frame(100,0,1)==frame(-100,200,1)
    assert frame(100,0,.5)!=frame(-100,200,.5)
    page.mouse.up()
    assert page.evaluate("()=>{parkPatch();return legs.every(l=>!l.cloth.geometry.attributes.lift.array.some(Boolean))}")
    assert not errors,errors
    browser.close()
    print('Passed')
