const createChat2ApiLoadBalancer = ({ providerRegistry, dataStore, modelMapper, failureThreshold = 3, recoveryMs = 60_000 } = {}) => {
  if (!providerRegistry || typeof providerRegistry.listProviders !== 'function' || typeof providerRegistry.getEffectiveModels !== 'function') {
    throw new Error('Chat2API 负载均衡器需要 Provider 注册表');
  }
  if (!dataStore || typeof dataStore.listAccounts !== 'function') {
    throw new Error('Chat2API 负载均衡器需要账号数据存储');
  }

  const roundRobinIndexes = new Map();
  const failures = new Map();

  const isFailed = (accountId) => {
    const failure = failures.get(accountId);
    if (!failure) {
      return false;
    }
    if (Date.now() - failure.lastFailTime > recoveryMs) {
      failures.delete(accountId);
      return false;
    }
    return failure.count >= failureThreshold;
  };

  const matchesMapping = (model, pattern) => {
    const normalizedModel = String(model || '').toLowerCase();
    const normalizedPattern = String(pattern || '').toLowerCase();
    if (!normalizedPattern.includes('*')) return normalizedModel === normalizedPattern;
    const parts = normalizedPattern.split('*');
    return parts.length === 2 && normalizedModel.startsWith(parts[0]) && normalizedModel.endsWith(parts[1]);
  };

  const resolveActualModel = async (model, provider) => {
    if (modelMapper && typeof modelMapper.resolveModel === 'function') {
      const mapping = await modelMapper.resolveModel(model, provider);
      return mapping && mapping.actualModel || model;
    }
    const effective = providerRegistry.getEffectiveModels(provider).find((item) => matchesMapping(model, item.displayName));
    if (effective) return effective.actualModelId;
    if (typeof dataStore.readCollection !== 'function') return model;
    const mappings = await dataStore.readCollection('modelMappings', []);
    const mapping = Array.isArray(mappings) ? mappings.find((item) => matchesMapping(model, item.model)) : null;
    return mapping && mapping.actualModel || model;
  };

  const supportsModel = (provider, requestedModel) => providerRegistry
    .getEffectiveModels(provider)
    .some((model) => model.displayName.toLowerCase() === requestedModel.toLowerCase()
      || (model.displayName.endsWith('*') && requestedModel.toLowerCase().startsWith(model.displayName.slice(0, -1).toLowerCase())));

  const availableCandidates = async (model, preferredProviderId, excludeFailed) => {
    const accounts = await dataStore.listAccounts();
    const providers = await providerRegistry.listProviders();
    const candidates = [];
    for (const provider of providers) {
      const providerMatches = !preferredProviderId || provider.id === preferredProviderId;
      const actualModel = await resolveActualModel(model, provider);
      const modelMatches = Boolean(preferredProviderId) || supportsModel(provider, model) || (actualModel !== model && supportsModel(provider, actualModel));
      if (provider.enabled === false || !providerMatches || !modelMatches) {
        continue;
      }
      for (const account of accounts) {
        if (account.providerId !== provider.id || account.enabled === false || account.secretConfigured === false || (account.status && account.status !== 'active')) {
          continue;
        }
        // 豆包旧凭证包使用todayLimit；与通用dailyLimit采用相同的发送前配额约束。
        const dailyLimit = account.dailyLimit ?? account.todayLimit;
        if (dailyLimit && (account.todayUsed || 0) >= dailyLimit) {
          continue;
        }
        if (excludeFailed && isFailed(account.accountId)) {
          continue;
        }
        candidates.push({ provider, account, actualModel });
      }
    }
    return candidates;
  };

  const selectRoundRobin = (candidates, model) => {
    const key = `${model}:${candidates.map((candidate) => candidate.provider.id).join(',')}`;
    const index = roundRobinIndexes.get(key) || 0;
    const selected = candidates[index % candidates.length];
    roundRobinIndexes.set(key, (index + 1) % candidates.length);
    return selected;
  };

  const selectAccount = async (model, strategy = 'round-robin', preferredProviderId, preferredAccountId, { requireSecret = false, requiredAccountId, allowedAccountIds } = {}) => {
    // 内部调用方可在发送前限定可用传输的账号池；未指定时保留旧Provider的全部候选。
    const allowedIds = Array.isArray(allowedAccountIds) ? new Set(allowedAccountIds) : null;
    // 语音调用要求已有登录凭证；默认保持既有聊天调用的候选契约。
    const candidates = (await availableCandidates(model, preferredProviderId, strategy === 'failover'))
      .filter(candidate => !requireSecret || candidate.account.secretConfigured === true)
      .filter(candidate => !allowedIds || allowedIds.has(candidate.account.accountId))
      // 显式网页语音绑定不允许退选；未传该字段的旧聊天/千问调用保持原行为。
      .filter(candidate => requiredAccountId === undefined || (candidate.account.accountId === requiredAccountId && !isFailed(candidate.account.accountId)));
    if (candidates.length === 0) {
      return null;
    }
    // 只有国内千问聊天优先使用最近实聊验证的浏览器账号。强制绑定和语音等专用调度不变。
    if (preferredProviderId === 'qwen' && !preferredAccountId && !requireSecret && strategy === 'round-robin') {
      const verified = candidates.filter(item => item.account.accountInfo?.browserChatVerifiedAt && !isFailed(item.account.accountId));
      if (verified.length) return verified.sort((a, b) =>
        Date.parse(b.account.accountInfo.browserChatVerifiedAt) - Date.parse(a.account.accountInfo.browserChatVerifiedAt))[0];
    }
    const preferred = preferredAccountId && candidates.find((candidate) => candidate.account.accountId === preferredAccountId && !isFailed(candidate.account.accountId));
    if (preferred) return preferred;
    // 已绑定账号的千问网页会话不能把原会话消息发送给另一个账号。
    if (preferredAccountId && preferredProviderId === 'qwen') return null;
    if (strategy === 'fill-first') {
      return candidates.reduce((best, candidate) => {
        const bestUsed = best.account.todayUsed || 0;
        const candidateUsed = candidate.account.todayUsed || 0;
        if (candidateUsed !== bestUsed) {
          return candidateUsed < bestUsed ? candidate : best;
        }
        return (candidate.account.lastUsed || 0) < (best.account.lastUsed || 0) ? candidate : best;
      });
    }
    if (strategy === 'failover') {
      const healthy = candidates.filter((candidate) => !isFailed(candidate.account.accountId));
      if (healthy.length > 0) {
        return selectRoundRobin(healthy, model);
      }
      return [...candidates].sort((left, right) => (failures.get(left.account.accountId)?.count || 0) - (failures.get(right.account.accountId)?.count || 0))[0];
    }
    return selectRoundRobin(candidates, model);
  };

  const markAccountFailed = (accountId) => {
    const current = failures.get(accountId) || { count: 0, lastFailTime: 0 };
    failures.set(accountId, { count: current.count + 1, lastFailTime: Date.now() });
  };

  const clearAccountFailure = (accountId) => failures.delete(accountId);

  return { selectAccount, markAccountFailed, clearAccountFailure, isFailed };
};

module.exports = { createChat2ApiLoadBalancer };
