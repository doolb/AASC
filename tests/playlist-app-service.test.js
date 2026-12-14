'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { PlaylistManager } = require('../src/apps/web-mediacenter/modules/media/playlist-app-service.js');

// 假媒体库管理器：内存目录树
const tree = {
    '/': [
        { name: 'b.mp4', path: '/b.mp4', type: 'file', mediaType: 'video', modifiedTime: new Date('2026-01-02'), url: '/media/1/b.mp4' },
        { name: 'readme.txt', path: '/readme.txt', type: 'file', mediaType: 'text', format: 'plain', modifiedTime: new Date('2026-01-02'), url: '/media/1/readme.txt' },
        { name: '相册', path: '/相册', type: 'folder', mediaType: 'folder' }
    ],
    '/相册': [
        { name: 'a.jpg', path: '/相册/a.jpg', type: 'file', mediaType: 'image', modifiedTime: new Date('2026-01-01'), url: '/media/1/a.jpg' },
        { name: 'c.gif', path: '/相册/c.gif', type: 'file', mediaType: 'gif', modifiedTime: new Date('2026-01-03'), url: '/media/1/c.gif' },
        { name: '子', path: '/相册/子', type: 'folder', mediaType: 'folder' }
    ],
    '/相册/子': [
        { name: 'd.jpg', path: '/相册/子/d.jpg', type: 'file', mediaType: 'image', modifiedTime: new Date('2026-01-04'), url: '/media/1/d.jpg' }
    ]
};

const fakeManager = {
    async list(libraryId, path) {
        return tree[path] || [];
    }
};

test('URL 列表保留顺序、类型及查询参数，并整体拒绝无效项', () => {
    const manager = new PlaylistManager(fakeManager);
    const urls = [
        { url: 'http://192.168.1.39:3089/api/proxy?url=https%3A%2F%2Fa.example%2Fvideo.m3u8%3Fx%3D1', mediaType: 'video', fileName: '视频' },
        { url: 'https://example.com/pic.gif', mediaType: 'gif', fileName: '动图' },
        { url: 'https://example.com/note', mediaType: 'text', format: 'markdown' }
    ];
    const result = manager.buildFromUrls(urls);
    assert.deepStrictEqual(result.map(item => item.mediaType), ['video', 'gif', 'text']);
    assert.strictEqual(result[0].url, urls[0].url);
    assert.strictEqual(result[2].format, 'markdown');
    for (const bad of ['file:///secret', 'http://user:pass@example.com/file', '/relative', 'javascript:alert(1)']) {
        assert.throws(() => manager.buildFromUrls([urls[0], { url: bad, mediaType: 'image' }]), /地址无效/);
    }
    assert.throws(() => manager.buildFromUrls([]), /数量/);
    assert.throws(() => manager.buildFromUrls([{ url: 'https://example.com/', mediaType: 'unknown' }]), /媒体类型/);
    assert.throws(() => manager.buildFromUrls([{ url: 'https://example.com/', mediaType: 'text', format: 'html' }]), /格式/);
    const fallback = 'http://192.168.1.39:3089/api/proxy?url=https%3A%2F%2Fexample.com%2Fa.webp';
    assert.equal(manager.buildFromUrls([{ url: 'https://example.com/a.webp', fallbackUrl: fallback, mediaType: 'image' }])[0].fallbackUrl, fallback);
    assert.throws(() => manager.buildFromUrls([{ url: 'https://example.com/a.webp', fallbackUrl: 'file:///etc/passwd', mediaType: 'image' }]), /备用地址/);
});

const htmlTree = {
    '/': [
        { name: 'index.html', path: '/index.html', type: 'file', mediaType: 'html', modifiedTime: new Date('2026-01-02'), url: '/media/1/index.html' },
        { name: 'a.jpg', path: '/a.jpg', type: 'file', mediaType: 'image', modifiedTime: new Date('2026-01-01'), url: '/media/1/a.jpg' }
    ]
};

const audioTree = {
    '/': [
        { name: 'voice.mp3', path: '/voice.mp3', type: 'file', mediaType: 'audio', modifiedTime: new Date('2026-01-01'), url: '/media/1/voice.mp3' },
        { name: 'sound.ogg', path: '/sound.ogg', type: 'file', mediaType: 'audio', modifiedTime: new Date('2026-01-02'), url: '/media/1/sound.ogg' }
    ]
};

const audioFakeManager = {
    async list(libraryId, path) {
        return audioTree[path] || [];
    }
};

const htmlFakeManager = {
    async list(libraryId, path) {
        return htmlTree[path] || [];
    }
};

test('buildFromLibrary 收集 html 媒体文件', async () => {
    const pm = new PlaylistManager(htmlFakeManager);
    const list = await pm.buildFromLibrary('lib1', '/', { recursive: false, mode: 'sequence', sortBy: 'name', direction: 'asc' });
    assert.deepStrictEqual(list.map(i => i.fileName), ['a.jpg', 'index.html']);
    assert.strictEqual(list[1].mediaType, 'html');
});

test('buildFromLibrary 收集 audio 媒体文件', async () => {
    const pm = new PlaylistManager(audioFakeManager);
    const list = await pm.buildFromLibrary('lib1', '/', { recursive: false, mode: 'sequence', sortBy: 'name', direction: 'asc' });
    assert.deepStrictEqual(list.map(i => i.fileName), ['sound.ogg', 'voice.mp3']);
    assert.deepStrictEqual(list.map(i => i.mediaType), ['audio', 'audio']);
});

test('buildFromLibrary 单层收集当前层全部媒体并过滤文件夹', async () => {
    const pm = new PlaylistManager(fakeManager);
    const list = await pm.buildFromLibrary('lib1', '/', { recursive: false, mode: 'sequence', sortBy: 'name', direction: 'asc' });
    assert.deepStrictEqual(list.map(i => i.fileName), ['b.mp4', 'readme.txt']);
    assert.strictEqual(list[0].url, '/media/1/b.mp4');
    assert.strictEqual(list[0].path, '/b.mp4');
    assert.strictEqual(list[1].format, 'plain');
});

test('buildFromLibrary 递归收集全部层级媒体', async () => {
    const pm = new PlaylistManager(fakeManager);
    const list = await pm.buildFromLibrary('lib1', '/', { recursive: true, mode: 'sequence', sortBy: 'name', direction: 'asc' });
    assert.deepStrictEqual(list.map(i => i.fileName), ['a.jpg', 'b.mp4', 'c.gif', 'd.jpg', 'readme.txt']);
});

test('buildFromLibrary 按时间正序', async () => {
    const pm = new PlaylistManager(fakeManager);
    const list = await pm.buildFromLibrary('lib1', '/相册', { recursive: true, mode: 'sequence', sortBy: 'time', direction: 'asc' });
    assert.deepStrictEqual(list.map(i => i.fileName), ['a.jpg', 'c.gif', 'd.jpg']);
});

test('buildFromLibrary 按时间反序', async () => {
    const pm = new PlaylistManager(fakeManager);
    const list = await pm.buildFromLibrary('lib1', '/相册', { recursive: true, mode: 'sequence', sortBy: 'time', direction: 'desc' });
    assert.deepStrictEqual(list.map(i => i.fileName), ['d.jpg', 'c.gif', 'a.jpg']);
});

test('buildFromLibrary 随机模式洗牌包含全部项且不重复', async () => {
    const pm = new PlaylistManager(fakeManager);
    const list = await pm.buildFromLibrary('lib1', '/相册', { recursive: true, mode: 'random' });
    const names = list.map(i => i.fileName).sort();
    assert.deepStrictEqual(names, ['a.jpg', 'c.gif', 'd.jpg']);
});

test('buildFromTemp 按文件名排序并保留 data', () => {
    const pm = new PlaylistManager(fakeManager);
    const files = [
        { name: 'b.png', data: 'BBB', mediaType: 'image', mimeType: 'image/png' },
        { name: 'a.png', data: 'AAA', mediaType: 'image', mimeType: 'image/png' }
    ];
    const list = pm.buildFromTemp(files, { mode: 'sequence', sortBy: 'name', direction: 'asc' });
    assert.deepStrictEqual(list.map(i => i.fileName), ['a.png', 'b.png']);
    assert.strictEqual(list[0].data, 'AAA');
    assert.strictEqual(list[0].mimeType, 'image/png');
});

test('buildFromLibrary 按 mediaTypes 筛选并兼容 web/image 映射', async () => {
    const pm = new PlaylistManager(fakeManager);
    const list = await pm.buildFromLibrary('lib1', '/', {
        recursive: true,
        mode: 'sequence',
        sortBy: 'name',
        direction: 'asc',
        mediaTypes: ['web', 'image']
    });

    assert.deepStrictEqual(list.map(i => [i.fileName, i.mediaType]), [
        ['a.jpg', 'image'],
        ['c.gif', 'gif'],
        ['d.jpg', 'image']
    ]);
});

test('buildFromLibrary mediaTypes 缺失、空数组或未知值时兼容旧客户端为全部类型', async () => {
    const pm = new PlaylistManager(fakeManager);

    const noTypes = await pm.buildFromLibrary('lib1', '/', {
        recursive: true,
        mode: 'sequence',
        sortBy: 'name',
        direction: 'asc'
    });
    const emptyTypes = await pm.buildFromLibrary('lib1', '/', {
        recursive: true,
        mode: 'sequence',
        sortBy: 'name',
        direction: 'asc',
        mediaTypes: []
    });
    const unknownTypes = await pm.buildFromLibrary('lib1', '/', {
        recursive: true,
        mode: 'sequence',
        sortBy: 'name',
        direction: 'asc',
        mediaTypes: ['unknown']
    });

    const expected = ['a.jpg', 'b.mp4', 'c.gif', 'd.jpg', 'readme.txt'];
    assert.deepStrictEqual(noTypes.map(i => i.fileName), expected);
    assert.deepStrictEqual(emptyTypes.map(i => i.fileName), expected);
    assert.deepStrictEqual(unknownTypes.map(i => i.fileName), expected);
});

test('buildFromLibrary mediaTypes 混合未知值时仅保留合法类型', async () => {
    const list = await new PlaylistManager(fakeManager).buildFromLibrary('library-1', '/', {
        sortBy: 'name',
        direction: 'asc',
        mediaTypes: ['text', 'unknown']
    });

    assert.deepStrictEqual(list.map(item => item.fileName), ['readme.txt']);
});

test('buildFromTemp 按 mediaTypes 筛选并保留 text MIME/format', () => {
    const pm = new PlaylistManager(fakeManager);
    const files = [
        { name: 'page.html', data: 'HTML', mediaType: 'html', mimeType: 'text/html' },
        { name: 'photo.jpg', data: 'IMG', mediaType: 'image', mimeType: 'image/jpeg' },
        { name: 'anim.gif', data: 'GIF', mediaType: 'gif', mimeType: 'image/gif' },
        { name: 'note.txt', data: 'TXT', mediaType: 'text', mimeType: 'text/plain', format: 'plain' }
    ];

    const list = pm.buildFromTemp(files, {
        mode: 'sequence',
        sortBy: 'name',
        direction: 'asc',
        mediaTypes: ['web', 'text']
    });

    assert.deepStrictEqual(list, [
        {
            data: 'TXT',
            fileName: 'note.txt',
            mediaType: 'text',
            mimeType: 'text/plain',
            tempPreviewKey: undefined,
            width: undefined,
            height: undefined,
            format: 'plain'
        },
        {
            data: 'HTML',
            fileName: 'page.html',
            mediaType: 'html',
            mimeType: 'text/html',
            tempPreviewKey: undefined,
            width: undefined,
            height: undefined
        }
    ]);
});

test('buildFromTemp 保留 tempPreviewKey 和预览元数据，供服务端回传最终 temp 播放列表顺序', () => {
    const pm = new PlaylistManager(fakeManager);
    const list = pm.buildFromTemp([{
        name: 'voice.mp3',
        data: 'AUDIO',
        mediaType: 'audio',
        mimeType: 'audio/mpeg',
        tempPreviewKey: 'temp-key-1',
        width: 320,
        height: 180
    }], {
        mode: 'sequence',
        sortBy: 'name',
        direction: 'asc',
        mediaTypes: ['audio']
    });

    assert.deepStrictEqual(list[0], {
        data: 'AUDIO',
        fileName: 'voice.mp3',
        mediaType: 'audio',
        mimeType: 'audio/mpeg',
        tempPreviewKey: 'temp-key-1',
        width: 320,
        height: 180
    });
});

test('逐目录播放延迟扫描多级目录，并在下一轮发现新增内容', async () => {
    const calls = [];
    const tree = {
        '/': [{ type: 'folder', name: 'A', path: '/A' }, { type: 'folder', name: 'B', path: '/B' }],
        '/A': [{ type: 'file', name: 'a.jpg', path: '/A/a.jpg', mediaType: 'image', url: '/a' }, { type: 'folder', name: 'A1', path: '/A/A1' }],
        '/A/A1': [{ type: 'file', name: 'b.jpg', path: '/A/A1/b.jpg', mediaType: 'image', url: '/b' }],
        '/B': []
    };
    const manager = new PlaylistManager({ async list(id, dir) { calls.push(dir); return tree[dir]; } });
    let cursor = manager.createDirectoryCursor('q', '/', { recursive: true, loop: true });
    let batch = await manager.nextDirectoryBatch(cursor);
    assert.deepEqual(calls, ['/', '/A']);
    assert.equal(batch.playlist[0].fileName, 'a.jpg');
    cursor = batch.cursor;
    tree['/A/A1'].push({ type: 'file', name: 'new.jpg', path: '/A/A1/new.jpg', mediaType: 'image', url: '/new' });
    batch = await manager.nextDirectoryBatch(cursor);
    assert.deepEqual(batch.playlist.map(x => x.fileName), ['b.jpg', 'new.jpg']);
    tree['/A'].push({ type: 'file', name: 'later.jpg', path: '/A/later.jpg', mediaType: 'image', url: '/later' });
    batch = await manager.nextDirectoryBatch(batch.cursor);
    assert.deepEqual(calls, ['/', '/A', '/A/A1', '/B', '/', '/A']);
    assert.deepEqual(batch.playlist.map(x => x.fileName), ['a.jpg', 'later.jpg']);
});

test('逐目录循环遇到全空目录时结束，读取失败不修改原游标', async () => {
    const manager = new PlaylistManager({ async list() { return []; } });
    const cursor = manager.createDirectoryCursor('q', '/', { recursive: true, loop: true });
    assert.deepEqual((await manager.nextDirectoryBatch(cursor)).playlist, []);
    await assert.rejects(manager.nextDirectoryBatch(cursor, async () => { throw new Error('网络错误'); }), /网络错误/);
    assert.deepEqual(cursor.stack, ['/']);
});
