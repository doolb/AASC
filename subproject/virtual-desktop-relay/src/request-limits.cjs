'use strict';

// 高频报文先核对单来源限额，再占用总预算。来源表只在当前时间窗内保留。
function requestBudget(perSource, total, clock = () => performance.now()) {
  const counts = new Map();
  let start = clock();
  let used = 0;
  return (source, cost = 1) => {
    if (!Number.isSafeInteger(cost) || cost < 1) return false;
    const now = clock();
    if (now - start >= 1000) {
      counts.clear();
      start = now;
      used = 0;
    }
    const count = counts.get(source) ?? 0;
    if (cost > total - used || cost > perSource - count) return false;
    counts.set(source, count + cost);
    used += cost;
    return true;
  };
}

// 并发按证书计算，独立于同一网段复用的 IP。配额在 close 时立即退回，拒绝的请求没有持久记录。
function connectionBudget(maximum, perSecond, total) {
  const active = new Map();
  const permit = requestBudget(perSecond, total);
  return (id, socket) => {
    const count = active.get(id) ?? 0;
    if (!id || count >= maximum || !permit(id)) return false;
    active.set(id, count + 1);
    socket.once('close', () => {
      const remaining = active.get(id) - 1;
      if (remaining) active.set(id, remaining);
      else active.delete(id);
    });
    return true;
  };
}
module.exports = { requestBudget, connectionBudget };
