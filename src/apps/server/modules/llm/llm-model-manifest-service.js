'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

function createModelError(message, code, statusCode = 400) {
    const error = new Error(message);
    error.code = code;
    error.statusCode = statusCode;
    return error;
}

function normalizeText(value, fallback = '') {
    return typeof value === 'string' ? value.trim() : fallback;
}

function normalizeFile(file) {
    const source = typeof file === 'string' ? { name: file } : file;
    if (!source || typeof source !== 'object') return null;
    const name = normalizeText(source.name);
    if (!name || path.basename(name) !== name) return null;
    return {
        name,
        expectedSize: Number.isInteger(source.size) && source.size >= 0
            ? source.size
            : null,
        expectedSha256: typeof source.sha256 === 'string'
            ? source.sha256.toLowerCase()
            : null
    };
}

function normalizeRemoteSource(source) {
    if (!source || typeof source !== 'object' || Array.isArray(source)) return null;
    const provider = normalizeText(source.provider).toLowerCase();
    const repository = normalizeText(source.repository);
    const revision = normalizeText(source.revision, 'master');
    if (provider !== 'modelscope'
        || !/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(repository)
        || !/^[A-Za-z0-9._-]+$/.test(revision)) {
        return null;
    }
    return { provider, repository, revision };
}

function normalizeAliases(modelId, aliases) {
    if (!Array.isArray(aliases)) return [];
    return [...new Set(aliases
        .map((alias) => normalizeText(alias))
        .filter((alias) => alias && alias !== modelId))];
}

function normalizeDefinition(model) {
    if (!model || typeof model !== 'object') return null;
    const modelId = normalizeText(model.modelId || model.id);
    const directory = normalizeText(model.directory, modelId);
    const files = Array.isArray(model.files)
        ? model.files.map(normalizeFile).filter(Boolean)
        : [];
    const source = model.source === undefined ? null : normalizeRemoteSource(model.source);
    if (!modelId || path.basename(modelId) !== modelId
        || !directory || path.basename(directory) !== directory
        || files.length === 0
        || (model.source !== undefined && !source)) {
        return null;
    }
    return {
        modelId,
        displayName: normalizeText(model.displayName, modelId),
        aliases: normalizeAliases(modelId, model.aliases),
        engine: normalizeText(model.engine, 'mnn-llm'),
       architecture: normalizeText(model.architecture),
        multimodal: model.multimodal === true,
       revision: normalizeText(model.revision),
        directory,
        enabled: model.enabled !== false,
        files,
        source
    };
}

function validateDefinitionNames(definitions) {
    const names = new Map();
    for (const definition of definitions) {
        for (const name of [definition.modelId, ...definition.aliases]) {
            const previousModelId = names.get(name);
            if (previousModelId) {
                throw createModelError(
                    `LLM 模型名映射冲突: ${name} -> ${previousModelId} / ${definition.modelId}`,
                    'MODEL_ALIAS_CONFLICT',
                    500
                );
            }
            names.set(name, definition.modelId);
        }
    }
    return definitions;
}

function resolveExistingPath(filePath) {
    try {
        return fs.realpathSync(filePath);
    } catch (error) {
        return path.resolve(filePath);
    }
}

function isSafeRegularFile(filePath, realRoot) {
    try {
        if (!fs.statSync(filePath).isFile()) return false;
        const realFilePath = resolveExistingPath(filePath);
        const rootPrefix = realRoot.endsWith(path.sep)
            ? realRoot
            : `${realRoot}${path.sep}`;
        return realFilePath.startsWith(rootPrefix);
    } catch (error) {
        return false;
    }
}

class LlmModelManifestService {
    constructor({
        modelRoot,
        manifestPath = path.join(modelRoot, 'manifest.json'),
        desktopModelId = null,
        offlineModelMetadataPath = null,
        clock = () => Date.now()
    }) {
        // 只有桌面服务显式指定固定模型。Node min 首装不含 res/models/llm 清单。
        this.desktopDefinition = desktopModelId ? normalizeDefinition(
            require('../model-distribution/llm-model-definitions.json').models.find(item => item.modelId === desktopModelId)
        ) : null;
        this.modelRoot = path.resolve(modelRoot);
        this.realModelRoot = resolveExistingPath(this.modelRoot);
        this.manifestPath = path.resolve(manifestPath);
        this.offlineModelMetadataPath = typeof offlineModelMetadataPath === 'string'
            && offlineModelMetadataPath.trim() !== ''
            ? path.resolve(offlineModelMetadataPath)
            : null;
        this.clock = clock;
        this.hashCache = new Map();
        this.manifestCache = null;
        this.offlineMetadataCache = null;
    }

    readDefinitions() {
        let stat;
        try {
            stat = fs.statSync(this.manifestPath);
        } catch (error) {
            // Offline 无权重安装仍可枚举小型模型定义；显式测试/在线目录保持空目录语义。
            if (error.code === 'ENOENT' && this.desktopDefinition) return [this.desktopDefinition];
            if (process.env.AASC_OFFLINE_MODE !== '1') return [];
            this.manifestPath = path.join(__dirname, '../model-distribution/llm-model-definitions.json');
            stat = fs.statSync(this.manifestPath);
        }

        if (this.manifestCache
            && this.manifestCache.mtimeMs === stat.mtimeMs
            && this.manifestCache.size === stat.size) {
            return this.manifestCache.definitions;
        }

        try {
            const document = JSON.parse(fs.readFileSync(this.manifestPath, 'utf8'));
            const definitions = validateDefinitionNames((Array.isArray(document) ? document : document.models)
                .map(normalizeDefinition)
                .filter(Boolean));
            if (this.desktopDefinition && !definitions.some(item => item.modelId === this.desktopDefinition.modelId)) {
                definitions.push(this.desktopDefinition);
                validateDefinitionNames(definitions);
            }
            this.manifestCache = { mtimeMs: stat.mtimeMs, size: stat.size, definitions };
            return definitions;
        } catch (error) {
            if (error && error.code) throw error;
            throw createModelError(`LLM 模型清单解析失败: ${error.message}`, 'MODEL_MANIFEST_INVALID', 500);
        }
    }

    findDefinition(modelId) {
        const normalizedId = normalizeText(modelId);
        return this.readDefinitions().find((definition) => definition.modelId === normalizedId) || null;
    }

    resolveModelId(modelName) {
        const normalizedName = normalizeText(modelName);
        if (!normalizedName) return null;
        const definition = this.readDefinitions().find((candidate) => (
            candidate.modelId === normalizedName || candidate.aliases.includes(normalizedName)
        ));
        return definition ? definition.modelId : null;
    }

    getModelDirectory(modelId) {
        const definition = this.findDefinition(modelId);
        if (!definition) {
            throw createModelError(`非法模型 ID: ${modelId}`, 'MODEL_INVALID_ID');
        }
        return path.resolve(this.modelRoot, definition.directory);
    }

    resolveDefinitionFile(definition, filename) {
        if (!definition || path.basename(filename) !== filename) {
            throw createModelError(`非法模型文件: ${filename}`, 'MODEL_INVALID_FILE');
        }
        const filePath = path.resolve(this.modelRoot, definition.directory, filename);
        const rootPrefix = `${this.modelRoot}${path.sep}`;
        if (!filePath.startsWith(rootPrefix)) {
            throw createModelError(`非法模型文件: ${filename}`, 'MODEL_INVALID_FILE');
        }
        return filePath;
    }

    getFileHash(filePath, stat) {
        const cached = this.hashCache.get(filePath);
        if (cached && cached.size === stat.size && cached.mtimeMs === stat.mtimeMs) {
            return cached.sha256;
        }
        const hash = crypto.createHash('sha256');
        const descriptor = fs.openSync(filePath, 'r');
        try {
            const buffer = Buffer.allocUnsafe(1024 * 1024);
            let offset = 0;
            while (offset < stat.size) {
                const count = fs.readSync(
                    descriptor,
                    buffer,
                    0,
                    Math.min(buffer.length, stat.size - offset),
                    offset
                );
                if (count === 0) break;
                hash.update(buffer.subarray(0, count));
                offset += count;
            }
        } finally {
            fs.closeSync(descriptor);
        }
        const sha256 = hash.digest('hex');
        this.hashCache.set(filePath, { size: stat.size, mtimeMs: stat.mtimeMs, sha256 });
        return sha256;
    }

    createFileManifest(definition, file) {
        if (definition.source) {
            if (!Number.isInteger(file.expectedSize) || file.expectedSize <= 0
                || !/^[0-9a-f]{64}$/i.test(file.expectedSha256 || '')) {
                return null;
            }
            return {
                name: file.name,
                size: file.expectedSize,
                sha256: file.expectedSha256
            };
        }
        const filePath = this.resolveDefinitionFile(definition, file.name);
        if (!isSafeRegularFile(filePath, this.realModelRoot)) return null;
        const stat = fs.statSync(filePath);
        const sha256 = this.getFileHash(filePath, stat);
        if (file.expectedSize !== null && file.expectedSize !== stat.size) return null;
        if (file.expectedSha256 && file.expectedSha256 !== sha256) return null;
        return { name: file.name, size: stat.size, sha256 };
    }

    readCacheMarker(definition) {
        const markerPath = path.join(this.getModelDirectory(definition.modelId), '.manifest.json');
        try {
            return JSON.parse(fs.readFileSync(markerPath, 'utf8'));
        } catch (error) {
            return null;
        }
    }

    isModelCacheReady(definition) {
        if (!definition) return false;
        if (this.readOfflineReadyModelIds().has(definition.modelId)) return true;
        if (!definition.source) {
            return definition.files.every((file) => this.createFileManifest(definition, file) !== null);
        }
        const marker = this.readCacheMarker(definition);
        if (!marker
            || marker.modelId !== definition.modelId
            || marker.revision !== definition.revision
            || !Array.isArray(marker.files)) {
            return false;
        }
        return definition.files.every((file) => {
            const markerFile = marker.files.find((candidate) => candidate.name === file.name);
            if (!markerFile
                || markerFile.size !== file.expectedSize
                || markerFile.sha256 !== file.expectedSha256) {
                return false;
            }
            const filePath = this.resolveDefinitionFile(definition, file.name);
            try {
                return isSafeRegularFile(filePath, this.realModelRoot)
                    && fs.statSync(filePath).size === file.expectedSize;
            } catch (error) {
                return false;
            }
        });
    }

    readOfflineReadyModelIds() {
        if (!this.offlineModelMetadataPath) return new Set();
        let stat;
        try {
            stat = fs.statSync(this.offlineModelMetadataPath);
        } catch (error) {
            return new Set();
        }
        if (this.offlineMetadataCache
            && this.offlineMetadataCache.mtimeMs === stat.mtimeMs
            && this.offlineMetadataCache.size === stat.size) {
            return this.offlineMetadataCache.modelIds;
        }
        const modelIds = new Set();
        try {
            const document = JSON.parse(fs.readFileSync(this.offlineModelMetadataPath, 'utf8'));
            if (Array.isArray(document?.models)) {
                for (const model of document.models) {
                    const modelId = normalizeText(model?.modelId || model?.id);
                    if (modelId && path.basename(modelId) === modelId) modelIds.add(modelId);
                }
            } else if (Array.isArray(document?.files)) {
                // 兼容旧版 offline 元数据，旧格式路径为 res/models/llm/<model>/file。
                for (const file of document.files) {
                    const relativePath = normalizeText(file?.path);
                    const match = /^res\/models\/llm\/([^/]+)\//u.exec(relativePath);
                    if (match && match[1] !== 'manifest.json') modelIds.add(match[1]);
                }
            }
        } catch (error) {
            // 元数据属于 APK 构建产物；读取失败时不将模型误判为 ready，主服务仍可启动。
            this.offlineMetadataCache = { mtimeMs: stat.mtimeMs, size: stat.size, modelIds };
            return modelIds;
        }
        this.offlineMetadataCache = { mtimeMs: stat.mtimeMs, size: stat.size, modelIds };
        return modelIds;
    }

    createModelManifest(definition, { includeIncomplete = false } = {}) {
        if (!definition.enabled) return null;
        const files = definition.files.map((file) => this.createFileManifest(definition, file));
        if (!includeIncomplete && files.some((file) => file === null)) return null;
        const safeFiles = files.filter(Boolean);
        const ready = this.isModelCacheReady(definition);
        return {
            id: definition.modelId,
            modelId: definition.modelId,
            displayName: definition.displayName,
            aliases: definition.aliases,
           engine: definition.engine,
           architecture: definition.architecture,
            multimodal: definition.multimodal,
           revision: definition.revision,
            source: definition.source,
            ready,
            totalBytes: safeFiles.reduce((total, file) => total + file.size, 0),
            files: safeFiles.map((file) => ({ ...file, cached: ready }))
        };
    }

    createManifest(options = {}) {
        const models = this.readDefinitions()
            .map((definition) => this.createModelManifest(definition, options))
            .filter(Boolean);
        return {
            status: 'success',
            group: 'llm',
            engine: 'mnn-llm',
            generatedAt: this.clock(),
            models
        };
    }

    resolveFile(modelId, filename) {
        return this.resolveDownload(modelId, filename).path;
    }

    resolveRemoteDownload(modelId, filename) {
        const definition = this.findDefinition(modelId);
        if (!definition || !definition.enabled) {
            throw createModelError(`非法模型 ID: ${modelId}`, 'MODEL_INVALID_ID');
        }
        const file = definition.files.find((candidate) => candidate.name === filename);
        if (!file) {
            throw createModelError(`非法模型文件: ${filename}`, 'MODEL_INVALID_FILE');
        }
        const manifestFile = this.createFileManifest(definition, file);
        if (!manifestFile || definition.source?.provider !== 'modelscope') {
            throw createModelError('模型没有可用的固定远端下载源', 'MODEL_NOT_FOUND', 404);
        }
        // 项目重导出的版本与原 ModelScope 仓库不同，按实际发布版本下载。
        if (definition.modelId === 'qwen3.5-0.8b-claude-opus-distilled-mnn' &&
            definition.revision === 'heretic-20261205-fp32-mnn361') {
            return { type: 'remote', size: manifestFile.size, sha256: manifestFile.sha256,
                url: `https://c.aasc.us/mnt/aimodel/llm/${definition.modelId}/${definition.revision}/${encodeURIComponent(filename)}` };
        }
        const [owner, repository] = definition.source.repository.split('/');
        const url = [
            'https://modelscope.cn/models',
            encodeURIComponent(owner),
            encodeURIComponent(repository),
            'resolve',
            encodeURIComponent(definition.source.revision),
            encodeURIComponent(filename)
        ].join('/');
        return {
            type: 'remote',
            url,
            size: manifestFile.size,
            sha256: manifestFile.sha256
        };
    }

    resolveDownload(modelId, filename) {
        const definition = this.findDefinition(modelId);
        if (!definition || !definition.enabled) {
            throw createModelError(`非法模型 ID: ${modelId}`, 'MODEL_INVALID_ID');
        }
        const file = definition.files.find((candidate) => candidate.name === filename);
        if (!file) {
            throw createModelError(`非法模型文件: ${filename}`, 'MODEL_INVALID_FILE');
        }
        const filePath = this.resolveDefinitionFile(definition, filename);
        const manifestFile = definition.source
            ? this.createCachedFileManifest(definition, file)
            : this.createFileManifest(definition, file);
        if (!manifestFile) {
            throw createModelError(
                definition.source ? '服务器模型缓存未就绪或校验失败' : '模型文件不存在或校验失败',
                definition.source ? 'MODEL_NOT_READY' : 'MODEL_NOT_FOUND',
                definition.source ? 409 : 404
            );
        }
        return { type: 'local', path: filePath, ...manifestFile };
    }

    createCachedFileManifest(definition, file) {
        const filePath = this.resolveDefinitionFile(definition, file.name);
        if (!isSafeRegularFile(filePath, this.realModelRoot)) return null;
        let stat;
        try {
            stat = fs.statSync(filePath);
        } catch (error) {
            return null;
        }
        if (stat.size !== file.expectedSize) return null;
        const sha256 = this.getFileHash(filePath, stat);
        if (sha256 !== file.expectedSha256) return null;
        return { name: file.name, size: stat.size, sha256, cached: true };
    }
}

module.exports = {
    LlmModelManifestService,
    createModelError,
    normalizeDefinition,
    normalizeRemoteSource
};
