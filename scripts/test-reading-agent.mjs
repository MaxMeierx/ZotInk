// Run with node --test scripts/test-reading-agent.mjs. No PDF, provider or key required.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'vite';

const server = await createServer({
  configFile: false,
  logLevel: 'silent',
  appType: 'custom',
  server: { middlewareMode: true, hmr: false, watch: null },
});
const agent = await server.ssrLoadModule('/src/services/readingAgent.ts');
const { splitPage, locate } = await server.ssrLoadModule('/src/services/readingIndex.ts');
const fetchBefore = globalThis.fetch;
after(async () => {
  globalThis.fetch = fetchBefore;
  await server.close();
});

function setup(windowSize = 65536) {
  const pages = Array.from({ length: 12 }, (_, i) => {
    const lines = [
      i === 0 ? 'Recall means coverage of relevant documents.' : 'Experiment ' + i,
      'Results of the sample queries. '.repeat(60),
    ];
    if (i === 11) lines.push('Appendix: dropout 0.15 was selected.');
    return {
      page: i + 1,
      blocks: splitPage(i + 1, lines),
      lines: lines.map((text) => ({ x: 0, y: 20, h: 10, maxX: 450, text })),
    };
  });
  const calls = [];
  const provider = {
    id: 'p',
    models: ['m'],
    baseUrl: 'http://localhost',
    apiKey: '',
    visionModels: ['m'],
    contextWindows: { m: windowSize },
  };
  const r = {
    index: { page: async (n) => pages[n - 1], all: async () => pages },
    settings: { providers: [provider], systemPrompt: 'Answer briefly' },
    model: 'm',
    providerId: 'p',
    reasoningEffort: 'off',
    page: 1,
    title: 'Test',
    trace: true,
    scope: 'auto',
    history: [],
    user: { role: 'user', content: '精读本文' },
    notesInstruction: '',
    signal: new AbortController().signal,
    progress() {},
    delta() {},
    reasoning() {},
    confirm: () => true,
  };
  globalThis.fetch = async (url, options) => {
    const body = JSON.parse(options.body);
    calls.push(body);
    return Response.json({ choices: [{ message: { content: 'Answer ' + calls.length } }] });
  };
  return { calls, provider, r, pages };
}

test('概念解释只请求一次，不带旧问答或无关正文；追问保留对象', async () => {
  const { calls, r } = setup();
  r.history = [
    { role: 'user', content: 'older subject' },
    { role: 'assistant', content: 'old answer' },
  ];
  r.user = { role: 'user', quote: 'Recall', pageIndex: 0, content: '请解释选中内容' };
  const first = await agent.runReadingAgent(r);
  assert.equal(calls.length, 1);
  const text = JSON.stringify(calls[0]);
  assert.match(text, /coverage of relevant/);
  assert.doesNotMatch(text, /old answer|Appendix|sample queries/);
  r.history = [r.user, { role: 'assistant', content: 'answer', topic: first.topic }];
  r.user = { role: 'user', content: '那它为什么重要？' };
  await agent.runReadingAgent(r);
  assert.match(JSON.stringify(calls[1]), /Recall/);
});

test('按需模式不会因全文关键词或精读口令自动发送整篇论文', async () => {
  const { r, calls } = setup();
  for (const content of ['全文逻辑是什么？', '总结这篇论文的核心贡献', '精读本文', 'Summarize this paper']) {
    r.user = { content };
    const answer = await agent.runReadingAgent(r);
    assert.equal(answer.deepRead, false);
    assert.doesNotMatch(JSON.stringify(calls.at(-1)), /Appendix/);
  }
  r.scope = 'full';
  r.user = { content: '全文逻辑是什么？' };
  await agent.runReadingAgent(r);
  assert.match(JSON.stringify(calls.at(-1)), /Appendix/);
});

test('通用术语不附正文和图片，询问本文中的定义才查英文段落', async () => {
  const { r, calls } = setup();
  r.user = { content: '什么是 ROC 曲线？' };
  const general = await agent.runReadingAgent(r);
  assert.equal(general.used.length, 0);
  assert.doesNotMatch(JSON.stringify(calls[0]), /Test|Recall|image_url/);
  r.user = { content: '本文中召回率的定义是什么？' };
  const definition = await agent.runReadingAgent(r);
  assert.match(JSON.stringify(calls[1]), /Recall means coverage/);
  assert(definition.used.length <= 2);
  assert.equal(calls.length, 2);
});

test('手动范围限制上下文；查参数可命中末页；全局问答覆盖所有页', async () => {
  const { calls, r } = setup();
  r.scope = 'selection';
  r.user = { content: '全文有多少查询？', quote: 'Recall', pageIndex: 0 };
  await agent.runReadingAgent(r);
  assert.doesNotMatch(JSON.stringify(calls[0]), /coverage|Appendix|sample queries/);
  r.scope = 'page';
  r.user.pageIndex = 5;
  await assert.rejects(agent.runReadingAgent(r), /当前页/);
  r.scope = 'auto';
  r.user = { content: 'dropout 参数是多少？' };
  await agent.runReadingAgent(r);
  assert.match(JSON.stringify(calls[1]), /Appendix/);
  assert.doesNotMatch(JSON.stringify(calls[1]), /coverage/);
  r.scope = 'full';
  r.user = { content: '精读本文' };
  await agent.runReadingAgent(r);
  assert.equal(calls.length, 3);
  const text = JSON.stringify(calls[2]);
  for (let p = 1; p <= 12; p++) assert(text.includes('[' + p + '.1]'));
});

test('分批前取消零请求，中断后可续读，末页只发送一次', async () => {
  const { r, calls } = setup(6000);
  r.scope = 'full';
  r.confirm = () => false;
  await assert.rejects(agent.runReadingAgent(r), /取消/);
  assert.equal(calls.length, 0);
  r.confirm = () => true;
  const c = new AbortController();
  r.signal = c.signal;
  r.progress = () => {
    if (calls.length === 1) c.abort();
  };
  await assert.rejects(agent.runReadingAgent(r), { name: 'AbortError' });
  assert.equal(calls.length, 1);
  r.signal = new AbortController().signal;
  r.progress = () => {};
  const result = await agent.runReadingAgent(r);
  assert.match(result.materials, /复用 1 批/);
  for (const word of ['coverage', 'Appendix'])
    assert.equal(calls.filter((c) => JSON.stringify(c).includes(word)).length, 1);
  assert(calls.length > 2);
});

test('框选只发一张图，独立提问不再发送，未开启视觉能力则阻止发图', async () => {
  const { r, calls, provider } = setup();
  const image = { page: 1, label: '截图', url: 'data:image/jpeg;base64,TEST' };
  r.scope = 'selection';
  r.user = { role: 'user', content: '解释这张图', image };
  await agent.runReadingAgent(r);
  assert.equal(calls[0].messages[1].content[1].image_url.url, image.url);
  assert.doesNotMatch(JSON.stringify(calls[0]), /coverage/);
  r.history = [r.user, { role: 'assistant', content: '图表解读' }];
  r.scope = 'auto';
  r.user = { content: '什么是 recall？' };
  await agent.runReadingAgent(r);
  assert.doesNotMatch(JSON.stringify(calls[1]), /image_url|图表解读/);
  r.user = { content: '解释公式', image };
  provider.visionModels = [];
  await assert.rejects(agent.runReadingAgent(r), /视觉模型/);
  assert.equal(calls.length, 2);
});

test('引用必须来自已发送材料，重复引文不误定位，数值冲突给出提示', () => {
  const { pages } = setup();
  const last = pages.at(-1).blocks.at(-1);
  const result = agent.verifyAnswer(
    '参数 0.55 [[' + last.id + '|dropout 0.15]] [[1.1|Recall means]] [[999.1|假引用]] [[IMG]]',
    [last],
    pages,
  );
  assert.equal(result.sources.length, 1);
  assert.equal(result.sources[0].page, 12);
  assert(result.sources[0].caution);
  assert.equal(result.sources[0].rects.length, 1);
  assert.equal(result.content.match(/出处未匹配/g).length, 3);
  assert.equal(locate(pages[0].lines, 'sample queries'), undefined);
});

test('导出到笔记前彻底清理出处未匹配、孤立角标与原始引文标签', () => {
  const dirty = [
    '本文方法提升了 3.2% 〔1〕〔出处未匹配〕。',
    '如图 3 所示（〔出处未匹配〕），模型收敛更快 [[3.2|converges faster]] (〔1〕, 〔2〕)。',
    '详见参考文献 [12] 和公式 [[IMG]]。',
    '  - 列表项一 〔1〕',
    '    - 嵌套子项 〔出处未匹配〕',
  ].join('\n');
  const cleaned = agent.cleanAiContentForNote(dirty);
  assert.equal(
    cleaned,
    [
      '本文方法提升了 3.2%。',
      '如图 3 所示，模型收敛更快。',
      '详见参考文献 [12] 和公式。',
      '  - 列表项一',
      '    - 嵌套子项',
    ].join('\n'),
  );
});

test('底层 fetch 忽略 AbortSignal 时（模拟安卓 CapacitorHttp），停止键仍能立即中断', async () => {
  const { r } = setup();
  const ctrl = new AbortController();
  r.signal = ctrl.signal;
  r.user = { role: 'user', content: '什么是 ROC 曲线？' };
  globalThis.fetch = () => new Promise(() => {});
  setTimeout(() => ctrl.abort(), 30);
  const start = Date.now();
  await assert.rejects(agent.runReadingAgent(r), { name: 'AbortError' });
  assert(Date.now() - start < 500, 'abort should reject immediately without waiting for fetch');
});
