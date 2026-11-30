// 广告一次请求一次结算；真实入口必须依赖微信完整观看回调，不把测试结果注入生产。
export function createRewardedAds({ wx, adUnitId = '' }) {
    let current = null, disposed = false;
    const available = () => !disposed && Boolean(adUnitId && wx?.createRewardedVideoAd);
    function watch() {
        if (current) return current.promise;
        if (!available()) return Promise.resolve({ completed: false, reason: 'unavailable' });
        let finish;
        const promise = new Promise(resolve => { finish = resolve; });
        const request = { promise, cancel: null };
        current = request;
        let ad, settled = false;
        function settle(completed, reason) {
            if (settled) return;
            settled = true;
            // 宿主销毁广告失败也必须完成请求，避免永久停在广告暂停状态。
            try { ad?.offClose?.(closed); ad?.offError?.(errored); ad?.destroy?.(); } catch (_) {}
            if (current === request) current = null;
            finish({ completed, reason });
        }
        const closed = result => settle(result?.isEnded === true, result?.isEnded === true ? 'completed' : 'interrupted');
        const errored = () => settle(false, 'error');
        request.cancel = () => settle(false, 'cancelled');
        // show 失败后仅重载重试一次；广告网络错误不产生无限重试或虚假权益。
        (async () => {
            try {
                ad = wx.createRewardedVideoAd({ adUnitId });
                ad.onClose(closed); ad.onError(errored);
                try { await ad.show(); }
                catch (_) { if (settled) return; await ad.load(); if (!settled) await ad.show(); }
            } catch (_) { settle(false, 'error'); }
        })();
        return promise;
    }
    return { available, watch, dispose() { disposed = true; current?.cancel(); } };
}
