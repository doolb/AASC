const assert = require('assert/strict');
const test = require('node:test');

const {
  buildResponsesPayload,
  extractResponsesText,
  normalizeChatTransport
} = require('./llm-service');

test('llm-service 首轮 Responses 请求发送完整上下文', () => {
  const messages = [
    { role: 'system', content: '你是助手' },
    { role: 'user', content: '第一轮' }
  ];
  const payload = buildResponsesPayload({
    messages,
    userMessage: '第一轮',
    state: null,
    fingerprint: 'fingerprint-1',
    model: 'qwen',
    maxTokens: 1000,
    temperature: 0.7
  });

  assert.deepEqual(payload.input, messages);
  assert.equal(payload.previous_response_id, undefined);
  assert.equal(payload.max_output_tokens, 1000);
  assert.equal(payload.stream, false);
});

test('llm-service Responses 续聊只发送当前输入并携带 previous_response_id', () => {
  const payload = buildResponsesPayload({
    messages: [
      { role: 'system', content: '旧系统提示' },
      { role: 'user', content: '旧问题' },
      { role: 'assistant', content: '旧回答' },
      { role: 'user', content: '新问题' }
    ],
    userMessage: '新问题',
    state: { conversationId: 'conv_1', latestResponseId: 'resp_1', fingerprint: 'fingerprint-1' },
    fingerprint: 'fingerprint-1',
    model: 'qwen',
    maxTokens: 1000,
    temperature: 0.7,
    stream: true
  });

  assert.deepEqual(payload.input, [{ role: 'user', content: '新问题' }]);
  assert.equal(payload.previous_response_id, 'resp_1');
  assert.equal(payload.conversation, undefined);
  assert.equal(payload.stream, true);
});

test('llm-service 可以提取 Responses 文本并按 profile 规范化 transport', () => {
  assert.equal(extractResponsesText({ output_text: '直接文本' }), '直接文本');
  assert.equal(extractResponsesText({ output: [{ type: 'message', content: [{ type: 'output_text', text: '嵌套文本' }] }] }), '嵌套文本');
  assert.deepEqual(normalizeChatTransport({
    protocol: 'openai-responses',
    apiUrl: 'https://llm.example/v1/chat/completions'
  }), {
    protocol: 'openai-responses',
    baseUrl: 'https://llm.example/v1'
  });
  assert.deepEqual(normalizeChatTransport({
    protocol: 'openai-completions',
    apiUrl: 'https://llm.example/v1/chat/completions'
  }), {
    protocol: 'openai-completions',
    baseUrl: 'https://llm.example/v1'
  });
  assert.equal(normalizeChatTransport({}).protocol, 'openai-responses');
});

test('offline 本机聊天将历史 HTTP 地址归一化到内置 HTTPS 回环', () => {
  assert.deepEqual(normalizeChatTransport({
    protocol: 'openai-responses',
    apiUrl: 'http://192.168.1.6:8081/v1/chat/completions'
  }, {
    offlineNodeMode: true,
    localLlmBaseUrl: 'https://127.0.0.1:8081/v1',
    localLlmHostnames: ['192.168.1.6']
  }), {
    protocol: 'openai-responses',
    baseUrl: 'https://127.0.0.1:8081/v1',
    requestUrl: 'https://127.0.0.1:8081/v1/chat/completions',
    requestOptions: { rejectUnauthorized: false },
    local: true
  });
});

test('offline 只改写本机地址，不改写外部 LLM 地址', () => {
  assert.deepEqual(normalizeChatTransport({
    protocol: 'openai-responses',
    apiUrl: 'http://llm.example:8081/v1/chat/completions'
  }, {
    offlineNodeMode: true,
    localLlmBaseUrl: 'https://127.0.0.1:8081/v1',
    localLlmHostnames: ['192.168.1.6']
  }), {
    protocol: 'openai-responses',
    baseUrl: 'http://llm.example:8081/v1'
  });
});

test('llm-service 不再暴露全局 Responses 地址和密钥', () => {
  const config = require('./llm-service').getConfig();
  assert.equal(Object.hasOwn(config, 'responsesBaseUrl'), false);
  assert.equal(Object.hasOwn(config, 'responsesApiKey'), false);
});

for (const scheme of ['http', 'https']) {
  test(`桌面本机 ${scheme} 网关按实际监听协议处理旧配置，Responses 流只发送一次`, async t => {
    const fs = require('node:fs');
    const { once } = require('node:events');
    const { createResponsesClient } = require('./llm-responses-client');
    const secure = scheme === 'https';
    if (secure && !['key', 'cert'].every(name => fs.existsSync(`res/certs/${name}.pem`))) {
      return t.skip('未配置本机 HTTPS 测试证书');
    }
    const requests = [];
    const handler = (req, res) => {
      requests.push([req.method, req.url]);
      req.resume();
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.end('data: {"type":"response.completed","response":{"id":"local"}}\n\n');
    };
    const server = secure ? require('node:https').createServer({
      key: fs.readFileSync('res/certs/key.pem'), cert: fs.readFileSync('res/certs/cert.pem')
    }, handler) : require('node:http').createServer(handler);
    t.after(() => { server.close(); server.closeAllConnections(); });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const port = server.address().port;
    const localLlmBaseUrl = `${scheme}://127.0.0.1:${port}/v1`;
    const runtime = { offlineNodeMode: false, localLlmBaseUrl, localLlmHostnames: [] };
    const apiUrl = `${secure ? 'http' : 'https'}://127.0.0.1:${port}/v1/chat/completions`;
    const transport = normalizeChatTransport({ apiUrl, protocol: 'openai-responses' }, runtime);
    const events = [];
    await createResponsesClient({ ...transport, timeoutMs: 5000 }).stream({ input: '测试', stream: true }, event => events.push(event.type));
    assert.deepEqual(requests, [['POST', '/v1/responses']]);
    assert.deepEqual(events, ['response.completed']);
    const chat = normalizeChatTransport({ apiUrl, protocol: 'openai-completions' }, runtime);
    assert.equal(chat.requestUrl, localLlmBaseUrl + '/chat/completions');
    assert.deepEqual(chat.requestOptions, secure ? { rejectUnauthorized: false } : {});
  });
}

test('桌面只匹配本机标准网关，保留外部、异端口和自定义路径的传输配置', () => {
  const localLlmBaseUrl = 'http://127.0.0.1:8081/v1';
  const runtime = { offlineNodeMode: false, localLlmBaseUrl, localLlmHostnames: ['192.168.1.6'] };
  for (const host of ['localhost', '[::1]', '192.168.1.6']) {
    assert.equal(normalizeChatTransport({ apiUrl: `https://${host}:8081/v1` }, runtime).baseUrl, localLlmBaseUrl);
  }
  for (const apiUrl of ['https://llm.example:8081/v1', 'https://localhost:8082/v1',
    'https://127.0.0.1:8081/custom/v1', 'https://localhost:8081/v1?tenant=a', 'https://localhost:8081/v1#x']) {
    assert.deepEqual(normalizeChatTransport({ apiUrl }, runtime), { protocol: 'openai-responses', baseUrl: apiUrl });
  }
});
