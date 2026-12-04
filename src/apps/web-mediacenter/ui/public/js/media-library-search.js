'use strict';

// 对应docs/spec/server-llm-media-search.md：切库/导航会退休旧查询，索引构建属于所属服务端。
window.MediaLibrarySearchUi = {
    sequence: 0, controller: null, pollTimer: null, indexState: null,
    base(library) { return window.MediaLibrary.getLibraryRequest(library, 'update')?.url; },
    sync() {
        const library = window.MediaLibrary.currentLibrary;
        const bar = document.getElementById('librarySearchBar');
        const searchable = window.MediaLibrary.activeTab === 'libraries' && library && ['local', 'http', 'https', 'smb', 'webdav', 'android-saf'].includes(library.type);
        if (bar) bar.hidden = !searchable;
        const button = document.getElementById('libraryIndexRefresh');
        if (button) button.hidden = !searchable || !(library.type === 'local' || library.rootPath);
        if (button && !button.hidden) {
            const key = `${library.id}:${library.rootPath || ''}`;
            if (this.statusKey !== key) {
                this.statusKey = key;
                void fetch(`${this.base(library)}/index`).then(response => window.MediaLibrary.parseResponse(response))
                    .then(value => { if (this.statusKey === key) this.showIndex(library, value.index); }).catch(() => {});
            }
        }
    },
    leave() {
        this.sequence++; this.controller?.abort(); this.controller = null;
        clearTimeout(this.pollTimer);
        for (const id of ['librarySearchStatus', 'libraryIndexStatus']) { const el = document.getElementById(id); if (el) el.textContent = ''; }
        const input = document.getElementById('librarySearchInput'); if (input) input.value = '';
        this.indexState = null;
        this.statusKey = null;
    },
    async search() {
        const media = window.MediaLibrary, library = media.currentLibrary;
        const keyword = document.getElementById('librarySearchInput')?.value.trim();
        if (!library || !keyword) return;
        this.controller?.abort(); this.controller = new AbortController();
        const sequence = ++this.sequence, status = document.getElementById('librarySearchStatus');
        status.textContent = '搜索中…';
        try {
            const query = new URLSearchParams({ keyword, limit: '100' });
            const result = await media.parseResponse(await fetch(`${this.base(library)}/search?${query}`, { signal: this.controller.signal }));
            if (sequence !== this.sequence || library.id !== media.currentLibrary?.id) return;
            media.renderFileList(result.items || []);
            if (result.index && (library.type === 'local' || library.rootPath)) this.showIndex(library, result.index);
            status.textContent = `找到${result.items.length}项 · ${result.method === 'locate' ? '索引搜索' : '目录搜索'}${result.truncated ? ' · 达到搜索上限，可缩小关键词' : ''}${result.warnings?.length ? ' · ' + result.warnings.join('；') : ''}`;
            const cards = document.querySelectorAll('#mediaLibraryContent .media-library-item');
            for (const [index, item] of result.items.entries()) {
                const card = cards[index]; if (!card) continue;
                card.classList.add('media-search-result');
                const location = document.createElement('div'); location.className = 'library-search-path'; location.textContent = item.path; location.title = item.path;
                card.querySelector('.item-name')?.after(location);
                const open = document.createElement('button'); open.type = 'button'; open.textContent = '所在目录';
                open.onclick = () => media.loadContent(item.path.slice(0, item.path.lastIndexOf('/')) || '/');
                card.querySelector('.item-actions')?.append(open);
                // 搜索可命中带引号的文件名，闭包绑定避免把名称拼进内联JS。
                const play = card.querySelector('.btn-play');
                if (play) { play.removeAttribute('onclick'); play.onclick = () => media.playMedia(media.getPlaybackUrl(item), item.mediaType, item.name, item.format || '', media.getPlaybackFallbackUrl(item)); }
                const remove = card.querySelector('.btn-delete');
                if (remove) { remove.removeAttribute('onclick'); remove.onclick = () => media.deleteItem(item.path); }
            }
        } catch (error) { if (sequence === this.sequence && error.name !== 'AbortError') status.textContent = error.message; }
    },
    clear() { const media = window.MediaLibrary; this.leave(); return media.loadContent(media.currentPath); },
    async refreshIndex() {
        const library = window.MediaLibrary.currentLibrary;
        if (!library) return;
        const action = ['queued', 'building'].includes(this.indexState) ? 'cancel' : 'refresh';
        try {
            const value = await window.MediaLibrary.parseResponse(await fetch(`${this.base(library)}/index`, { method: 'POST',
                headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action }) }));
            this.showIndex(library, value.index);
        } catch (error) { window.showToast?.(error.message, 'error'); }
    },
    showIndex(library, value) {
        if (library.id !== window.MediaLibrary.currentLibrary?.id) return;
        this.indexState = value.state;
        const busy = ['queued', 'building'].includes(value.state);
        const names = { queued: '等待建立索引', building: '建立索引中', ready: '索引已就绪', failed: '索引建立失败', cancelled: '已停止建立索引', not_built: '尚未建立索引' };
        document.getElementById('libraryIndexStatus').textContent = `${names[value.state] || value.state}${value.updatedAt ? ' · ' + new Date(value.updatedAt).toLocaleString() : ''}${value.error ? '：' + value.error : ''}`;
        document.getElementById('libraryIndexRefresh').textContent = busy ? '停止建立索引' : '建立/刷新索引';
        clearTimeout(this.pollTimer);
        if (busy) this.pollTimer = setTimeout(async () => {
            try {
                const result = await window.MediaLibrary.parseResponse(await fetch(`${this.base(library)}/index`));
                this.showIndex(library, result.index);
            } catch (error) { if (library.id === window.MediaLibrary.currentLibrary?.id) document.getElementById('libraryIndexStatus').textContent = error.message; }
        }, 2000);
    }
};
