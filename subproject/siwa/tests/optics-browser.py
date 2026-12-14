"""Run with a local server on port 8000 and Playwright + Chromium installed."""
import base64
import os
import shutil
from playwright.sync_api import sync_playwright

errors = []
with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=shutil.which("chromium"),
                                 headless=not os.getenv("DISPLAY"),
                                 args=["--enable-unsafe-swiftshader"])
    page = browser.new_page(viewport={"width": 390, "height": 790})
    page.set_default_timeout(180000)
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
    page.goto("http://localhost:8000/?model=pmx&view=lower", wait_until="domcontentloaded")
    print("Loaded")
    page.evaluate("""()=>{
      for(const [id,value] of Object.entries({fiberIOR:1.78,fiberDirection:22,skinDiffusion:0})){
        const input=document.getElementById(id);
        input.value=value;
        input.dispatchEvent(new Event('input'));
      }
      stance.selectedIndex=2;
      stance.dispatchEvent(new Event('change'));
      rain.click();
      liquidControls.open=opticalPanel.open=true;
      opticalPanel.scrollIntoView({block:'center'});
    }""")
    assert page.evaluate("[optics.fiberIOR.value,optics.fiberDirection.value,optics.skinDiffusion.value]") == [1.78,.22,0]
    page.locator("#finishFile").set_input_files({
        "name":"test.png","mimeType":"image/png",
        "buffer":base64.b64decode(page.evaluate("""()=>{const c=document.createElement("canvas");c.width=c.height=2;const g=c.getContext("2d");g.fillStyle="rgb(120,220,230)";g.fillRect(0,0,2,2);return c.toDataURL().split(",")[1]}"""))
    })
    page.wait_for_function("optics.hasFinish.value === 1")
    page.evaluate("()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))")
    page.screenshot(path="/tmp/pbr-mobile.png")
    page.evaluate("clearFinish.click()")
    assert page.evaluate("optics.hasFinish.value === 0 && optics.finishMap.value === null")
    assert not errors, errors
    browser.close()
    print("Optics controls, texture, rain and pose passed")
