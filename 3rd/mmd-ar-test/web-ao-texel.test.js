'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const test = require('node:test');
const puppeteer = require('puppeteer-core');

// 共用显示端已合入整数重建、边界修正和法线诊断。只在测试服务器的内存中回退
// 两段旧算法，保留真实页面的尺寸预算、渲染管线和相对导入，不向生成文件重复注入预览。
function makeLegacyPreviews(source) {
  const background = 'gl_FragColor = testNormalPreview ? vec4(0.0) : vec4(1.0);';
  const composite = /float actualDepth = texelFetch\(tDepth, depthPixel\(vUv\), 0\)\.r;[\s\S]*?gl_FragColor = vec4\(preview\.rgb, color\.a\);/gu;
  assert.equal(source.split(background).length, 2, '找不到唯一的法线背景分支');
  assert.equal(source.match(composite)?.length, 1, '找不到唯一的法线合成分支');
  const edgeBaseline = source.replace(background, 'gl_FragColor = vec4(1.0);')
    .replace(composite, 'gl_FragColor = vec4(texture2D(tAo, vUv).rgb, color.a);');

  // 旧版在归一化坐标上直接加减一个深度像素。半分辨率中心恰好落在纹素边界时，
  // 浮点取整会使两侧采到不等距的邻点。用旧公式作对照，检查倾斜平面的色差。
  const start = edgeBaseline.indexOf('    ivec2 centerPixel = edgeSourcePixel(ivec2(gl_FragCoord.xy));');
  const end = edgeBaseline.indexOf('    if (normal.z < 0.0) normal = -normal;', start);
  assert.ok(start > edgeBaseline.indexOf('const AO_FRAGMENT =') && start < end
    && end < edgeBaseline.indexOf('const BLUR_FRAGMENT ='), '无法定位 AO 法线差分');
  const baseline = edgeBaseline.slice(0, start) + `    vec2 centerUv = vUv;
    float centerDepth = texture2D(tDepth, vUv).r;
    if (centerDepth >= 0.99999) {
        gl_FragColor = vec4(1.0);
        return;
    }
    vec3 center = viewPosition(vUv, centerDepth);
    vec2 dx = vec2(1.0 / fullResolution.x, 0.0);
    vec2 dy = vec2(0.0, 1.0 / fullResolution.y);
    float r = texture2D(tDepth, vUv + dx).r;
    float l = texture2D(tDepth, vUv - dx).r;
    float t = texture2D(tDepth, vUv + dy).r;
    float b = texture2D(tDepth, vUv - dy).r;
    vec3 tangentX = abs(r - centerDepth) < abs(l - centerDepth)
        ? viewPosition(vUv + dx, r) - center : center - viewPosition(vUv - dx, l);
    vec3 tangentY = abs(t - centerDepth) < abs(b - centerDepth)
        ? viewPosition(vUv + dy, t) - center : center - viewPosition(vUv - dy, b);
    vec3 normal = normalize(cross(tangentX, tangentY));
` + edgeBaseline.slice(end);
  return { baseline, edgeBaseline };
}

// 用已知法线的倾斜平面验证低分辨率差分，避免只检查 shader 文本而漏掉屏幕条带。
test('AO 整数深度像素在全/半分辨率、奇数尺寸和预算缩放下还原一致法线', async () => {
  const root = path.join(__dirname, 'web-dist');
  const { baseline, edgeBaseline } = makeLegacyPreviews(fs.readFileSync(path.join(root, 'js/display-pmx-ao.mjs'), 'utf8'));
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/') {
      res.setHeader('Content-Type', 'text/html');
      res.end('<!doctype html><body></body>');
      return;
    }
    res.setHeader('Content-Type', 'text/javascript');
    if (url.pathname === '/js/baseline.mjs') { res.end(baseline); return; }
    if (url.pathname === '/js/edge-baseline.mjs') { res.end(edgeBaseline); return; }
    const file = path.resolve(root, '.' + url.pathname);
    if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      res.writeHead(404).end(); return;
    }
    fs.createReadStream(file).pipe(res);
  });
  let browser;
  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    browser = await puppeteer.launch({ executablePath: process.env.PUPPETEER_EXECUTABLE_PATH || '/usr/bin/chromium',
      headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => {
      if (message.type() === 'error' && /shader|compile|webgl/i.test(message.text())) errors.push(message.text());
    });
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    const results = await page.evaluate(async () => {
      const THREE = await import('/js/vendor/three/three.module.js');
      const fixed = await import('/js/display-pmx-ao.mjs');
      const old = await import('/js/baseline.mjs');
      const oldEdges = await import('/js/edge-baseline.mjs');
      const renderer = new THREE.WebGLRenderer({ alpha: true, preserveDrawingBuffer: true });
      renderer.setClearColor(0, 0);
      const scene = new THREE.Scene();
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(300, 300), new THREE.MeshBasicMaterial());
      mesh.rotation.set(0.3, 0.2, 0);
      scene.add(mesh);
      const camera = new THREE.PerspectiveCamera(50, 1, 24, 75);
      camera.position.z = 40;
      const expectedNormal = new THREE.Vector3(0, 0, 1).applyQuaternion(mesh.quaternion);
      const expected = expectedNormal.toArray().map(value => Math.round((value * 0.5 + 0.5) * 255));
      const results = [];
      window.MmdArTestNormalPreview = true;
      for (const [name, module] of [['before', old], ['after', fixed]]) {
        const ao = module.createPmxAmbientOcclusion({ THREE, renderer, scene, camera });
        for (const [width, height] of [[320, 240], [321, 239], [129, 1471], [1, 1]]) {
          renderer.setSize(width, height);
          camera.aspect = width / height;
          camera.updateProjectionMatrix();
          ao.resize(width, height);
          for (const resolution of ['half', 'full']) {
            ao.setResolution(resolution);
            ao.render();
            const gl = renderer.getContext();
            const w = Math.min(20, width), h = Math.min(20, height);
            const bytes = new Uint8Array(w * h * 4);
            gl.readPixels(Math.floor((width - w) / 2), Math.floor((height - h) / 2), w, h, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
            const target = width === 1 ? [128, 128, 255] : expected;
            let maxError = 0;
            for (let i = 0; i < bytes.length; i += 4) {
              for (let c = 0; c < 3; c++) maxError = Math.max(maxError, Math.abs(bytes[i + c] - target[c]));
            }
            results.push({ name, width, height, resolution, maxError, glError: gl.getError() });
          }
        }
        window.MmdArTestNormalPreview = false;
        ao.render();
        window.MmdArTestNormalPreview = true;
        ao.dispose();
      }
      // 倾斜轮廓和细条覆盖部分低分辨率像素，检查背景白色是否污染前景、细条是否被裁掉。
      renderer.setSize(128, 128);
      camera.aspect = 1;
      camera.updateProjectionMatrix();
      mesh.scale.setScalar(0.04);
      mesh.position.x = 0.17;
      const thin = new THREE.Mesh(new THREE.PlaneGeometry(0.25, 10), mesh.material);
      thin.position.x = 10.17;
      scene.add(thin);
      for (const [variant, module] of [['before', oldEdges], ['after', fixed]]) {
        const ao = module.createPmxAmbientOcclusion({ THREE, renderer, scene, camera });
        ao.resize(128, 128);
        for (const backgroundAlpha of [0, 1]) {
          renderer.setClearColor(0x172031, backgroundAlpha);
          const reads = [];
          for (const resolution of ['full', 'half']) {
            ao.setResolution(resolution);
            ao.render();
            const gl = renderer.getContext();
            const bytes = new Uint8Array(128 * 128 * 4);
            gl.readPixels(0, 0, 128, 128, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
            reads.push(bytes);
          }
          let whitePixels = 0, alphaMismatch = 0;
          for (let i = 0; i < reads[1].length; i += 4) {
            if (reads[1][i + 3] > 0 && reads[1][i] > 250 && reads[1][i + 1] > 250
              && reads[1][i + 2] > 250) whitePixels++;
            if (reads[0][i + 3] !== reads[1][i + 3]) alphaMismatch++;
          }
          results.push({ name: 'edges', variant, backgroundAlpha, whitePixels, alphaMismatch });
        }
        ao.dispose();
      }
      thin.geometry.dispose();
      renderer.dispose();
      mesh.geometry.dispose();
      mesh.material.dispose();
      return results;
    });
    console.log(JSON.stringify(results));
    assert.deepEqual(errors, []);
    for (const result of results.filter(item => item.name === 'after')) {
      assert.equal(result.glError, 0);
      assert.ok(result.maxError <= 3, JSON.stringify(result));
    }
    const edges = results.filter(item => item.name === 'edges');
    assert.ok(edges.some(item => item.variant === 'before' && item.whitePixels > 0), '应复现旧预览白边');
    for (const result of edges.filter(item => item.variant === 'after')) {
      assert.equal(result.whitePixels, 0, JSON.stringify(result));
      assert.equal(result.alphaMismatch, 0, '全/半预览轮廓及细条透明度应一致');
    }
  } finally {
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
});
