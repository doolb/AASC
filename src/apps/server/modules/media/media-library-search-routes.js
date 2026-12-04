'use strict';
const { normalizeRemoteMediaUrl } = require('../../../../framework/aasc/media-index-service');
const { requestRemoteMediaLibrary, buildRemoteMediaProxyPath } = require('../../../../framework/aasc/remote-media-library');

// 这里只新增媒体查询/索引业务操作，rootPath仍走已有库配置保存流程。
function registerMediaSearchRoutes(app, { manager, registry }) {
    const local = '/api/media-libraries/:id';
    const remote = '/api/aasc/servers/:nodeId/media-libraries/:id';
    const handle = (action, isRemote) => async (req, res) => {
        const controller = new AbortController();
        const close = () => { if (!res.writableEnded) controller.abort(); };
        res.once('close', close);
        try {
            const payload = { id: req.params.id, keyword: req.query.keyword, limit: req.query.limit,
                action: action === 'status' ? 'status' : req.body?.action || 'refresh' };
            let result;
            if (isRemote) {
                result = await requestRemoteMediaLibrary({ registry, nodeId: req.params.nodeId,
                    command: action === 'search' ? 'media.library.search' : 'media.library.index', payload, timeoutMs: 15000 });
                if (action === 'search') {
                    const node = registry.get(req.params.nodeId);
                    result.items = (result.items || []).map(item => ({ ...item,
                        url: normalizeRemoteMediaUrl(item.url, node.url, req.params.id, item.path),
                        directUrl: normalizeRemoteMediaUrl(item.url, node.url, req.params.id, item.path),
                        proxyUrl: buildRemoteMediaProxyPath(req.params.nodeId, req.params.id, item.path) }));
                }
            } else {
                result = action === 'search'
                    ? await manager.search(req.params.id, payload.keyword, { limit: payload.limit, signal: controller.signal })
                    : { index: await manager.mediaIndex(req.params.id, payload.action) };
            }
            if (!res.destroyed) res.json({ status: 'success', ...result });
        } catch (error) {
            if (!res.destroyed) res.status(400).json({ status: 'error', message: error.message });
        } finally { res.removeListener('close', close); }
    };
    for (const [prefix, isRemote] of [[local, false], [remote, true]]) {
        app.get(`${prefix}/search`, handle('search', isRemote));
        app.get(`${prefix}/index`, handle('status', isRemote));
        app.post(`${prefix}/index`, handle('index', isRemote));
    }
}
module.exports = { registerMediaSearchRoutes };
