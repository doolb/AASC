'use strict';
// 自测伪代码：docs/spec/server-llm-media-search.md自测章节。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { registerMediaSearchRoutes } = require('../src/apps/server/modules/media/media-library-search-routes');
const { createRemoteMediaLibraryHandlers } = require('../src/framework/aasc/remote-media-library');

test('查询与索引业务接口区分本机/所属节点，远端媒体保持直连及代理地址', async t => {
    const calls = [], app = express(); app.use(express.json());
    registerMediaSearchRoutes(app, { manager: {
        async search(id, keyword, options) { calls.push({ id, keyword, options }); return { items: [], method: 'scan', truncated: false }; },
        async mediaIndex(id, action) { calls.push({ id, action }); return { state: action === 'refresh' ? 'queued' : 'ready' }; }
    }, registry: { get: id => ({ nodeId: id, status: 'online', connected: true, url: 'http://remote-host:8081' }),
        request: async (node, command, payload) => {
            calls.push({ node, command, payload });
            return command === 'media.library.search' ? { items: [{ path: '/电影/a #.mp4', url: 'http://localhost:8081/api/media-libraries/h/proxy/test', mediaType: 'video' }], method: 'locate' } : { index: { state: 'ready' } };
        } } });
    const server = await new Promise(resolve => { const value = app.listen(0, '127.0.0.1', () => resolve(value)); });
    t.after(() => new Promise(resolve => server.close(resolve)));
    const base = `http://127.0.0.1:${server.address().port}`;
    const local = await (await fetch(`${base}/api/media-libraries/l/search?keyword=hello&limit=12`)).json();
    assert.equal(local.method, 'scan'); assert.equal(calls[0].options.limit, '12');
    await fetch(`${base}/api/media-libraries/l/index`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'refresh' }) });
    assert.equal(calls.at(-1).action, 'refresh');
    const remote = await (await fetch(`${base}/api/aasc/servers/node/media-libraries/h/search?keyword=hello`)).json();
    assert.equal(calls.at(-1).command, 'media.library.search');
    assert.equal(new URL(remote.items[0].url).host, 'remote-host:8081');
    assert.match(remote.items[0].proxyUrl, /^\/api\/aasc\/servers\/node\/media-libraries\/h\/proxy\//);
    const status = await (await fetch(`${base}/api/aasc/servers/node/media-libraries/h/index`)).json();
    assert.equal(status.index.state, 'ready'); assert.equal(calls.at(-1).payload.action, 'status');
});

test('AASC所属节点保存rootPath并调用同一搜索与私有索引管理器', async () => {
    const calls = [];
    const handlers = createRemoteMediaLibraryHandlers({ mediaLibraryManager: {
        async addLibraryFromConfig(config) { calls.push(config); return config; },
        updateLibraryConfig(id, updates) { calls.push({ id, ...updates }); return { id, ...updates }; },
        search: async (...args) => { calls.push(args); return { items: [], method: 'locate' }; },
        mediaIndex: async (...args) => { calls.push(args); return { state: 'queued' }; }
    } });
    const added = await handlers.get('media.library.add')({ id: 'a', type: 'http', rootPath: '/srv/http', password: 'hidden' });
    assert.equal(added.library.rootPath, '/srv/http'); assert.equal(added.library.password, undefined);
    await handlers.get('media.library.update')({ id: 'a', rootPath: '/new' }); assert.equal(calls.at(-1).rootPath, '/new');
    await handlers.get('media.library.search')({ id: 'a', keyword: 'hello', limit: 3 }); assert.deepEqual(calls.at(-1), ['a', 'hello', { limit: 3 }]);
    await handlers.get('media.library.index')({ id: 'a', action: 'cancel' }); assert.deepEqual(calls.at(-1), ['a', 'cancel']);
});
