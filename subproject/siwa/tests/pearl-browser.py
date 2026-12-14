"""Check PBR nylon, lighting, wet fabric and linear output on the deployed page."""
from playwright.sync_api import sync_playwright
import os, shutil
with sync_playwright() as pw:
    b=pw.chromium.launch(executable_path=shutil.which("chromium"),headless=not os.getenv('DISPLAY'),args=['--enable-unsafe-swiftshader'])
    p=b.new_page(viewport={'width':850,'height':730})
    errors=[]
    def report(m):
        print(str(m)[:1400],flush=True)
        errors.append(str(m))
    p.on('pageerror',report)
    p.on('console',lambda m:report(m.text) if m.type=='error' or 'GL_INVALID' in m.text else None)
    p.set_default_timeout(240000)
    p.goto('http://localhost:8000/?model=pmx&view=lower&look=pearl',wait_until='domcontentloaded')
    print("Loaded",flush=True)
    assert p.evaluate('[fabric.color,fabric.denier,optics.fiberSheen.value,legs[0].uniforms.sockMatte.value]')==[1,64,.58,.64]
    p.evaluate("()=>{hint.classList.add('gone');stillAir.checked=true;goalAngle=angle=.15;positionCamera()}")
    for key,action in [('soft',''),('pearl',"diffuseFill.value=0;diffuseFill.dispatchEvent(new Event('input'))"),('skin',"""sockCut.value='.39';sockCut.dispatchEvent(new Event('change'));zoomFactor=1.75;cameraFocus.y=1.88;updateLens()"""),('dark',"""fabric.color=0;sockThickness.value=20;sockThickness.oninput();sockMatte.value=0;sockMatte.dispatchEvent(new Event('input'));rain.click()""")]:
        p.evaluate('()=>{'+action+'}')
        p.wait_for_timeout(550)
        p.screenshot(path='/tmp/linear-'+key+'.png')
        print(key,flush=True)
        assert not errors
    # Hold geometry and weather constant during each radiance comparison.
    result=p.evaluate("""()=>{
      const gl=renderer.getContext();
      function light(id,value){
        const input=document.getElementById(id);
        input.value=value;input.dispatchEvent(new Event('input'));
        renderFrame();
        const rgba=new Uint8Array(220*270*4);
        gl.readPixels(315,35,220,270,gl.RGBA,gl.UNSIGNED_BYTE,rgba);
        return rgba.reduce((sum,v,i)=>sum+(i%4===3?0:v),0);
      }
      const low=light('skyStrength',15),high=light('skyStrength',125);
      const flat=light('fiberSheen',0),fuzz=light('fiberSheen',100);
      const raw=light('screenScatter',0),diffuse=light('screenScatter',100);
      return [low,high,flat,fuzz,raw,diffuse,gl.getError()];
    }""")
    print('lighting',result,flush=True)
    low,high,flat,fuzz,raw,diffuse,err=result
    assert low<high and flat!=fuzz and raw!=diffuse and not err and not errors
    b.close()
