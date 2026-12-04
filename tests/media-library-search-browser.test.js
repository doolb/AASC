'use strict';
// 自测伪代码：docs/spec/server-llm-media-search.md自测章节。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const puppeteer = require('puppeteer');

async function pageFor(t) {
    const browser = await puppeteer.launch({ executablePath: '/usr/bin/chromium', headless: true, args: ['--no-sandbox'] });
    t.after(() => browser.close());
    const page = await browser.newPage();
    await page.setContent('<section id="panel-media"><div id="librarySearchBar"><input id="librarySearchInput"><button id="libraryIndexRefresh"></button><span id="libraryIndexStatus"></span><span id="librarySearchStatus"></span></div><div id="mediaLibraryContent"></div></section>');
    for (const file of ['media-library.css', 'control-workspace.css']) await page.addStyleTag({ path: path.resolve('src/apps/web-mediacenter/ui/public/css', file) });
    await page.addScriptTag({ path: path.resolve('src/apps/web-mediacenter/ui/public/js/media-library.js') });
    await page.addScriptTag({ path: path.resolve('src/apps/web-mediacenter/ui/public/js/media-library-search.js') });
    await page.evaluate(() => {
        window.showToast = () => {};
        MediaLibrary.currentLibrary = { id: 'a', sourceLibraryId: 'a', type: 'local', readonly: true };
        MediaLibrary.libraries = [MediaLibrary.currentLibrary];
    });
    return page;
}

test('HTTP根路径添加/编辑表单及所属服务器保存，非HTTP不显示根目录', { timeout: 30000 }, async t => {
    const page = await pageFor(t);
    const value = await page.evaluate(async () => {
        MediaLibrary.getTargetNodes = () => [{ nodeId: 'main-server', name: 'main', isLocal: true }];
        MediaLibrary.loadTaskMediaProviders = async () => {};
        MediaLibrary.showAddLibraryDialog();
        MediaLibrary.onTypeChange('http');
        const http = getComputedStyle(document.querySelector('.http-search-only')).display;
        MediaLibrary.onTypeChange('local');
        const local = getComputedStyle(document.querySelector('.http-search-only')).display;
        MediaLibrary.libraries = [{ id: 'h', type: 'http', name: 'site', rootPath: '/srv/http' }];
        MediaLibrary.showEditLibraryDialog('h');
        const root = document.getElementById('libRootPath').value;
        document.getElementById('libRootPath').value = '/new-root';
        window.fetch = async (url, init) => { window.saved = { url, body: JSON.parse(init.body) }; return { ok: true, json: async () => ({ status: 'success' }) }; };
        MediaLibrary.loadLibraries = async () => {}; MediaLibrary.render = () => {};
        await MediaLibrary.updateLibraryFromForm('h');
        return { http, local, root, saved: window.saved };
    });
    assert.equal(value.http, 'block'); assert.equal(value.local, 'none'); assert.equal(value.root, '/srv/http');
    assert.equal(value.saved.url, '/api/media-libraries/h'); assert.equal(value.saved.body.rootPath, '/new-root');
});

test('切库取消旧搜索，带引号的名称通过闭包播放，显示相对目录并支持导航', { timeout: 30000 }, async t => {
    const page = await pageFor(t);
    await page.evaluate(() => {
        window.rendered = 0;
        window.fetch = () => new Promise(resolve => { window.resolveOld = resolve; });
        document.getElementById('librarySearchInput').value = 'old';
        window.old = MediaLibrarySearchUi.search();
    });
    await page.evaluate(async () => {
        MediaLibrarySearchUi.leave(); MediaLibrary.currentLibrary = { id: 'b', type: 'local', readonly: true };
        window.resolveOld({ ok: true, json: async () => ({ status: 'success', items: [{ name: 'old' }], method: 'locate' }) });
        await window.old;
    });
    assert.equal(await page.$eval('#mediaLibraryContent', element => element.textContent), '');
    await page.evaluate(async () => {
        const name = "hello 'quoted'.mp3";
        window.fetch = async () => ({ ok: true, json: async () => ({ status: 'success', method: 'locate', items: [{ name, path: '/music/' + name, type: 'file', mediaType: 'audio', url: '/media/a.mp3', size: 4 }] }) });
        document.getElementById('librarySearchInput').value = 'hello';
        MediaLibrary.playMedia = (...args) => { window.played = args; };
        MediaLibrary.loadContent = value => { window.navigated = value; };
        await MediaLibrarySearchUi.search();
    });
    await page.click('#mediaLibraryContent .btn-play');
    assert.equal(await page.evaluate(() => window.played[2]), "hello 'quoted'.mp3");
    await page.click('#mediaLibraryContent .item-actions button:last-child');
    assert.equal(await page.evaluate(() => window.navigated), '/music');
    assert.match(await page.$eval('#mediaLibraryContent', element => element.textContent), /\/music\/hello/);
    assert.equal(await page.$eval('.library-search-path', element => {
        const rect = element.getBoundingClientRect(), card = element.closest('.media-library-item').getBoundingClientRect();
        return rect.height > 10 && rect.top >= card.top && rect.bottom <= card.bottom;
    }), true, '相对路径在真实卡片CSS下可见且未被裁切');
});

test('独立索引建立和取消使用业务操作，切库后旧状态不覆盖界面', { timeout: 30000 }, async t => {
    const page = await pageFor(t);
    const values = await page.evaluate(async () => {
        window.actions = [];
        window.fetch = async (url, init) => {
            actions.push(JSON.parse(init.body).action);
            return { ok: true, json: async () => ({ status: 'success', index: { state: actions.length === 1 ? 'building' : 'cancelled' } }) };
        };
        await MediaLibrarySearchUi.refreshIndex();
        await MediaLibrarySearchUi.refreshIndex();
        const status = document.getElementById('libraryIndexStatus').textContent;
        MediaLibrary.currentLibrary = { id: 'b' }; MediaLibrarySearchUi.leave();
        MediaLibrarySearchUi.showIndex({ id: 'a' }, { state: 'ready' });
        return { actions, status, next: document.getElementById('libraryIndexStatus').textContent };
    });
    assert.deepEqual(values.actions, ['refresh', 'cancel']); assert.match(values.status, /停止/); assert.equal(values.next, '');
});
