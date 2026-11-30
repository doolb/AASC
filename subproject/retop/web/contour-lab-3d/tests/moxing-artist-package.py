"""整理独立候选的纹理、模型包与同机位对照，不改动来源文件。"""
from pathlib import Path
import json
import zipfile
from PIL import Image, ImageDraw, ImageFont, ImageChops, ImageStat

root = Path(__file__).resolve().parents[3] / 'artifacts/moxing-artist-rebuild-2026-11-27'
font = ImageFont.truetype('C:/Windows/Fonts/msyh.ttc', 24)
names = [('artist', '美术 LOW'), ('baseline', '本轮基线 2122'), ('candidate', '重建候选 3200')]

for name in ['baseline', 'candidate']:
    folder = root / name
    raw = folder / 'retop-low.rgba'
    if raw.exists():
        Image.frombytes('RGBA', (2048, 2048), raw.read_bytes()).save(folder / 'retop-low-basecolor.png')
        with zipfile.ZipFile(folder / 'retop-low.zip', 'w', zipfile.ZIP_DEFLATED) as archive:
            for filename in ['retop-low.obj', 'retop-low.mtl', 'retop-low-basecolor.png', 'retop-low-uv.svg', 'report.json']:
                archive.write(folder / filename, filename)

metrics = {}
for mode in ['gray', 'color', 'wire']:
    if not all((root / f'{key}-{mode}-front.png').exists() for key, _ in names):
        continue
    for view in ['front', 'right', 'back', 'oblique45']:
        out = Image.new('RGB', (1500, 560), '#edf0e7')
        draw = ImageDraw.Draw(out)
        for i, (key, title) in enumerate(names):
            im = Image.open(root / f'{key}-{mode}-{view}.png').convert('RGB')
            out.paste(im.resize((500, 500)), (i * 500, 50))
            draw.text((i * 500 + 110, 10), title, fill='#234d3e', font=font)
        out.save(root / f'compare-{mode}-{view}.png')
    face = Image.new('RGB', (1500, 450), '#edf0e7')
    draw = ImageDraw.Draw(face)
    crops = []
    for i, (key, title) in enumerate(names):
        im = Image.open(root / f'{key}-{mode}-front.png').convert('RGB').crop((320, 140, 680, 445))
        crops.append(im)
        face.paste(im.resize((500, 400)), (i * 500, 50))
        draw.text((i * 500 + 110, 10), title, fill='#234d3e', font=font)
    face.save(root / f'compare-{mode}-face.png')
    # 相同归一化身高和相机下的固定画面差异，仅辅助审查，不代表美术质量评分。
    metrics[mode] = {key: sum(ImageStat.Stat(ImageChops.difference(crops[0], crops[i])).mean) / 3 for i, key in [(1, 'baseline'), (2, 'candidate')]}
(root / 'screen-comparison.json').write_text(json.dumps({'method': '固定正面头部裁切RGB平均绝对差；同身高同相机，非美术质量评分', 'values': metrics}, ensure_ascii=False, indent=2), encoding='utf-8')
html = '''<!doctype html><meta charset="utf-8"><title>小闪低模对照</title><style>body{font:16px system-ui;background:#eef1e8;color:#193b32;margin:24px}img{max-width:100%;display:block;margin:12px 0}a{color:#28684f}</style><h1>小闪美术低模对照</h1><p>左：美术 LOW；中：本轮2122面基线；右：3200面候选。候选仅由 HIgh.obj 和 HIGH.png 制作。</p><p><a href="candidate/retop-low.zip">下载候选模型包</a> · <a href="candidate/report.json">验证报告</a></p><p>候选尚有美术形体和手绘细节差异，请结合灰模及侧面审查。</p>'''
for mode in ['color', 'gray', 'wire']:
    for view in ['front', 'face', 'right', 'back', 'oblique45']:
        filename = f'compare-{mode}-{view}.png'
        if (root / filename).exists():
            html += f'<h2>{mode} · {view}</h2><img src="{filename}">'
(root / 'review.html').write_text(html, encoding='utf-8')
print('已整理纹理、ZIP和实际对照图')
