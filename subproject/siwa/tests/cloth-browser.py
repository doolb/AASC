"""Test a posed PMX or procedural leg under pressure, roll, removal and recovery."""
from playwright.sync_api import sync_playwright
import os, shutil, sys
model=sys.argv[1] if len(sys.argv)>1 else "pmx"
with sync_playwright() as pw:
    browser=pw.chromium.launch(executable_path=shutil.which('chromium'),headless=not os.getenv('DISPLAY'),args=['--enable-unsafe-swiftshader'])
    page=browser.new_page(viewport={'width':850,'height':730})
    page.set_default_timeout(180000)
    errors=[]
    page.on('pageerror',lambda e:errors.append(str(e)))
    page.on('console',lambda m:errors.append(m.text) if m.type=='error' else None)
    page.goto('http://localhost:8000/?model='+model+'&view=lower',wait_until='domcontentloaded')
    print('Loaded',errors)
    page.evaluate("""()=>{
     hint.classList.add('gone');stillAir.checked=true;
     sockCut.value='.64';sockCut.dispatchEvent(new Event('change'));
     stance.selectedIndex=2;stance.dispatchEvent(new Event('change'));
     goalAngle=angle=.19;positionCamera();
     for(let i=0;i<90;i++)stepTissue(1/90);
    }""")
    assert page.evaluate("Math.min(...pressureRows)<-.005")
    page.screenshot(path='/tmp/'+model+'-cuff.png')
    page.evaluate("""()=>{wear.click();weather.stepSocks(performance.now()+2200);wear.click();wear.click();
       for(let i=0;i<60;i++)stepTissue(1/90)}""")
    page.wait_for_function("legs[0].cuffMesh.visible")
    print("rolling",page.evaluate('legs[0].uniforms.cuffV.value'),errors)
    page.screenshot(path='/tmp/'+model+'-rolling.png')
    page.evaluate("()=>{weather.stepSocks(performance.now()+8000);removeAll.click();weather.stepSocks(performance.now()+8000);for(let i=0;i<140;i++)stepTissue(1/90)}")
    assert page.evaluate("legs.every(l=>!l.cloth.visible&&!l.cuffMesh.visible)&&pressureRows.every(x=>Math.abs(x)<.00001)")
    page.evaluate("()=>{wear.click();weather.stepSocks(performance.now()+8000);rain.click()}")
    assert page.evaluate("legs.every(l=>l.cloth.visible&&l.uniforms.cuffV.value===.64)")
    page.screenshot(path='/tmp/'+model+'-reworn.png')
    print(errors)
    assert not errors
    browser.close()
    print('Passed')
