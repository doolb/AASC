// 只打包新版关卡和小游戏所需模块；生成目录为本地构建输出，不进入源码提交。
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { build } from 'esbuild';
import { createState, verifyPlan } from '../web/pig-level/engine.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const source = path.join(root, 'minigame/pig-game');
const out = path.join(root, 'dist/pig-minigame');
const appid = process.env.PIG_MINIGAME_APPID || 'touristappid';
const adUnitId = process.env.PIG_MINIGAME_AD_UNIT_ID || '';
if (appid !== 'touristappid' && !/^wx[\da-f]{16}$/i.test(appid)) throw new Error('PIG_MINIGAME_APPID 格式不正确');
if (adUnitId && !/^adunit-[\da-z]+$/i.test(adUnitId)) throw new Error('PIG_MINIGAME_AD_UNIT_ID 格式不正确');
const files = (await fs.readdir(path.join(root, 'web/pig-level'))).filter(name => /^level-\d+\.json$/.test(name)).sort((a, b) => Number(a.match(/\d+/)[0]) - Number(b.match(/\d+/)[0]));
const levels = [];
for (const filename of files) {
    const data = JSON.parse(await fs.readFile(path.join(root, 'web/pig-level', filename), 'utf8'));
    createState(data); verifyPlan(data);
    const { id, columns, rows, pigs, ducks = [], cages = [], steps = [], intro = [] } = data;
    levels.push({ id, columns, rows, pigs, ducks, cages, steps, intro });
}
await fs.mkdir(out, { recursive: true });
const plugin = {
    name: 'mini-platform', setup(builder) {
        builder.onResolve({ filter: /^minigame:/ }, args => ({ path: args.path, namespace: 'mini-data' }));
        builder.onLoad({ filter: /.*/, namespace: 'mini-data' }, args => ({ contents: `export default ${JSON.stringify(args.path === 'minigame:levels' ? levels : { adUnitId })}`, loader: 'js' }));
        // 共享网页缓存参数不参与模块身份；打包后同一引擎/Three 仅存在一份。
        builder.onResolve({ filter: /\?v=/ }, args => ({ path: path.resolve(path.dirname(args.importer), args.path.split('?')[0]) }));
    }
};
await build({ entryPoints: [path.join(source, 'game.mjs')], outfile: path.join(out, 'game.js'), bundle: true, format: 'iife', platform: 'browser', target: 'es2020', minify: true,
    plugins: [plugin], inject: [path.join(source, 'compat.mjs')], legalComments: 'eof' });
await fs.copyFile(path.join(root, 'web/pig-level/assets/ui/mitu-rounded-OFL.txt'), path.join(out, 'FONT-LICENSE.txt'));
// 单一粗字重同时供小游戏与预览使用，整包计入字体大小；失败时回退本机字体。
await fs.copyFile(path.join(root, 'web/pig-level/assets/ui/mitu-rounded-900-v1.woff2'), path.join(out, 'mitu-rounded.woff2'));
await fs.rm(path.join(out, 'preview-font.woff2'), { force: true });
const config = { description: '迷途猪 · 新版关卡', appid, projectname: '迷途猪', compileType: 'game', libVersion: 'latest',
    setting: { urlCheck: true, es6: true, minified: true }, packOptions: { ignore: [{ type: 'file', value: 'index.html' }, { type: 'file', value: 'build-manifest.json' }] } };
await fs.writeFile(path.join(out, 'project.config.json'), JSON.stringify(config, null, 2) + '\n');
await fs.writeFile(path.join(out, 'game.json'), JSON.stringify({ deviceOrientation: 'portrait', showStatusBar: false }, null, 2) + '\n');
await fs.writeFile(path.join(out, 'index.html'), `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no"><title>迷途猪 · 小游戏开发预览</title><style>@font-face{font-family:'Mitu Rounded';src:url('./mitu-rounded.woff2')}html,body{margin:0;width:100%;height:100%;overflow:hidden;background:#e8dcca}canvas{display:block;width:100%;height:100%;touch-action:none}p{position:absolute;top:20%;color:#732c4e;font:18px sans-serif}</style><canvas></canvas><script src="./game.js"></script></html>`);
const javascript = await fs.readFile(path.join(out, 'game.js'));
const mainBytes = javascript.length + (await fs.stat(path.join(out, 'game.json'))).size + (await fs.stat(path.join(out, 'FONT-LICENSE.txt'))).size + (await fs.stat(path.join(out, 'mitu-rounded.woff2'))).size;
if (mainBytes > 4 * 1024 * 1024) throw new Error(`小游戏主包超过 4MiB：${mainBytes}`);
const manifest = { levels: levels.map(level => level.id), answerUnavailable: levels.filter(level => !level.steps.length).map(level => level.id), appidConfigured: appid !== 'touristappid', adConfigured: Boolean(adUnitId), mainBytes,
    sha256: createHash('sha256').update(javascript).digest('hex') };
await fs.writeFile(path.join(out, 'build-manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
console.log(JSON.stringify({ output: out, ...manifest, levels: manifest.levels.length }, null, 2));
