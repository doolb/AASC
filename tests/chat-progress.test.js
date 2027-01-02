'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { normalizeChatProgress } = require('../src/core/utils/chat-progress');

test('聊天进度只允许固定状态与文案，不透出上游凭据或原始消息', () => {
    assert.deepEqual(normalizeChatProgress({ code: 'doubao_signature_refreshing', message: 'Cookie=secret', signature: 'private' }),
        { code: 'doubao_signature_refreshing', message: '正在重新获取豆包签名…' });
    assert.equal(normalizeChatProgress({ code: 'unknown', message: 'secret' }), null);
    assert.equal(normalizeChatProgress({ code: '__proto__' }), null);
});

test('实际LLM经游戏和SubAI双桥即时传状态，状态不进正文/TTS/历史且不阻止原有无输出重试', async t => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'aasc-chat-progress-'));
    t.after(() => fs.rm(directory, { recursive: true, force: true }));
    const source = `
      const assert=require('node:assert/strict');
      const paths=require.resolve('./src/apps/server/modules/config/user-config-paths');
      require.cache[paths]={id:paths,filename:paths,loaded:true,exports:{USER_CONFIG_DIR:process.argv[1]}};
      const chat=require('./src/external/llm/llm-service');
      const {createSubAiChatBridge}=require('./src/apps/server/modules/sub-ai/sub-ai-chat-bridge');
      const {runGameAwareChat}=require('./src/apps/server/modules/game/game-chat-bridge');
      chat.init({llmProfiles:[{name:'isolated',mode:'llm',model:'mock',protocol:'openai-responses',apiUrl:'http://invalid.test/v1'}]});
      const statuses=[],speech=[];let calls=0,release;const gate=new Promise(resolve=>{release=resolve});
      const client={async stream(payload,emit){calls++;
        emit({type:'response.progress',code:'doubao_signature_refreshing',message:'Cookie=secret'});
        emit({type:'response.progress',code:'unknown',message:'private'});
        if(calls===1)throw Object.assign(new Error('socket hang up'),{code:'ECONNRESET'});
        await gate;emit({type:'response.progress',code:'doubao_signature_retrying'});
        emit({type:'response.output_text.delta',delta:'早上好。'});
        emit({type:'response.completed',response:{id:'resp_progress',output_text:'早上好。'}});
      }};
      (async()=>{
        const bridge=createSubAiChatBridge(chat,{dispatch:async()=>{throw Error('不应调用任务')}});
        const job=runGameAwareChat({chat:bridge,gameService:{snapshot:()=>null},displayId:'test',content:'早',
          options:{tierOverride:{model:'mock',providerId:'doubaochat',client}},
          callbacks:{onStatus:s=>{statuses.push(s);if(statuses.length===1)throw Error('提示端暂时不可用')},onSentence:s=>speech.push(s)}});
        await new Promise(resolve=>setImmediate(resolve));
        assert.equal(statuses[0].message,'正在重新获取豆包签名…');
        release();const result=await job;
        assert.equal(calls,2);assert.equal(result.message,'早上好。');
        assert.equal(statuses.at(-1).code,'doubao_signature_retrying');
        assert.doesNotMatch(JSON.stringify(statuses),/Cookie|secret|private/);
        assert.doesNotMatch(speech.join(''),/签名/);
        chat.addMessage({role:'assistant',content:result.message});
        assert.doesNotMatch(JSON.stringify(chat.getHistory()),/签名|signature|secret/);chat.shutdown();
      })().catch(e=>{console.error(e);process.exitCode=1});
    `;
    await promisify(execFile)(process.execPath, ['-e', source, directory], { cwd: path.resolve(__dirname, '..'), timeout: 15000 });
});

test('本地推理分片估速、原生精确解码速度、首字、空输出与无计时兼容', () => {
    const { createInferenceMeter } = require('../src/external/llm/llm-inference-metrics');
    const { LlmGatewayService } = require('../src/apps/server/modules/llm/llm-gateway-service');
    let time = 100;
    const meter = createInferenceMeter(() => time);
    assert.equal(meter.push(''), null);
    assert.equal(meter.push('<think>\n'), null);
    time += 250;
    assert.equal(meter.push('你好').ttftMs, 250);
    time += 50;
    assert.equal(meter.push('啊').tokensPerSecond, 20);
    time += 450;
    const response = LlmGatewayService.prototype.createResponsesResponse({}, {
        metrics: { decodeMs: 500, private: 'secret' }, usage: { prompt_tokens: 50, completion_tokens: 16 }
    });
    assert.doesNotMatch(JSON.stringify(response), /secret/);
    assert.deepEqual(meter.finish(response), { estimated: false, final: true, tokensPerSecond: 32,
        ttftMs: 250, totalMs: 750, inputTokens: 50, outputTokens: 16 });
    delete response.aasc_decode_ms;
    assert.equal(meter.finish(response).tokensPerSecond, 30);
    assert.equal(meter.finish(response).estimated, true);
    const empty = createInferenceMeter(() => time).finish();
    assert.equal(empty.ttftMs, null);
    assert.equal(empty.tokensPerSecond, null);
    assert.equal(empty.outputTokens, null);
});

test('本地 Responses 经真实 HTTP 流与 SubAI 桥传递性能，朗读和正文不含统计', async t => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'aasc-chat-perf-'));
    t.after(() => fs.rm(directory, { recursive: true, force: true }));
    const source = `
        const assert = require('node:assert/strict');
        const paths = require.resolve('./src/apps/server/modules/config/user-config-paths');
        require.cache[paths] = { id: paths, filename: paths, loaded: true, exports: { USER_CONFIG_DIR: process.argv[1] } };
        const chat = require('./src/external/llm/llm-service');
        const { createSubAiChatBridge } = require('./src/apps/server/modules/sub-ai/sub-ai-chat-bridge');
        const { LlmGatewayService } = require('./src/apps/server/modules/llm/llm-gateway-service');
        const server = require('node:http').createServer((req, res) => {
            req.resume();
            res.writeHead(200, { 'Content-Type': 'text/event-stream' });
            const emit = event => res.write('data: ' + JSON.stringify(event) + '\\n\\n');
            for (const delta of ['早', '上好。']) emit({ type: 'response.output_text.delta', delta });
            const response = LlmGatewayService.prototype.createResponsesResponse({ requestId: 'r', modelId: 'mock' },
                { text: '早上好。', metrics: { decodeMs: 100 }, usage: { prompt_tokens: 50, completion_tokens: 4 } });
            emit({ type: 'response.completed', response });
            res.end();
        });
        server.listen(0, '127.0.0.1', async () => {
            try {
                const apiUrl = 'http://127.0.0.1:' + server.address().port + '/v1';
                chat.init({ llmProfiles: [{ name: 'default', mode: 'llm', protocol: 'openai-responses', apiUrl, model: 'mock' }] });
                const samples = [], speech = [];
                const bridge = createSubAiChatBridge(chat, { injectPrompt: false });
                const result = await bridge.chatStream('早', { onInferenceMetrics: m => samples.push(m) },
                    { onSentence: text => speech.push(text) });
                assert.equal(result.message, '早上好。', result.error);
                assert.equal(speech.join(''), '早上好。');
                assert.equal(samples.length, 3);
                assert.equal(samples.at(-1).tokensPerSecond, 40);
                assert.equal(samples.at(-1).estimated, false);
                const record = chat.addMessage({ role: 'assistant', content: result.message, inferenceMetrics: samples.at(-1) });
                assert.equal(record.inferenceMetrics.inputTokens, 50);
            } catch (error) { console.error(error); process.exitCode = 1; }
            finally { server.close(); chat.shutdown(); }
        });
    `;
    await promisify(execFile)(process.execPath, ['-e', source, directory], { cwd: path.resolve(__dirname, '..'), timeout: 15000 });
});

test('跨分片闭合思考后立即补发结束快照，正文和完成帧保留同一耗时', () => {
    const { createReasoningPreview } = require('../src/apps/server/modules/chat/chat-reasoning-preview');
    const { createThinkOutputFilter } = require('../src/external/llm/think-output-filter');
    const filter = createThinkOutputFilter();
    const frames = [];
    let now = 100;
    const preview = createReasoningPreview(frame => frames.push(frame), () => now);
    for (const chunk of ['<think>第一行', '\n第二行</thi', 'nk>']) {
        const result = filter.push(chunk);
        if (result.reasoningDelta) preview.chunk('', result.message, result.reasoning);
        if (filter.justClosed()) preview.end();
        now += 500;
    }
    assert.equal(frames.length, 3);
    assert.equal(frames[1].reasoningMs, undefined);
    assert.equal(frames[2].message, '');
    assert.equal(frames[2].reasoningMs, 1000);
    preview.chunk('好', '好', frames[2].reasoning);
    assert.deepEqual(preview.complete(), { reasoningMs: 1000 });
});
