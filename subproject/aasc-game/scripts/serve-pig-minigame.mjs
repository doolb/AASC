import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../dist/pig-minigame/', import.meta.url));
const allowed = new Map([['/', 'text/html'], ['/index.html', 'text/html'], ['/game.js', 'text/javascript'], ['/mitu-rounded.woff2', 'font/woff2'], ['/build-manifest.json', 'application/json']]);
http.createServer(async (request, response) => {
    try {
        const name = new URL(request.url, 'http://localhost').pathname;
        if (!allowed.has(name)) { response.writeHead(404).end(); return; }
        const bytes = await fs.readFile(path.join(root, name === '/' ? 'index.html' : name.slice(1)));
        response.writeHead(200, { 'Content-Type': allowed.get(name), 'Cache-Control': 'no-store' }).end(bytes);
    } catch (_) { response.writeHead(500).end('请先运行 npm run build:pig-minigame'); }
}).listen(Number(process.env.PORT || 8790), '127.0.0.1', () => console.log('小游戏开发预览：http://127.0.0.1:' + (process.env.PORT || 8790)));
