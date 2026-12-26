import type { AiProviderConfig, AiSettings, ReasoningEffort } from '../types';
import { createAbortError, raceWithAbort, smartFetch } from './http';

export type AiMessageContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } };

export interface AiChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string | AiMessageContentPart[];
}

export const AI_PRESETS = [
  {
    name: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    models: ['deepseek-chat', 'deepseek-reasoner'],
  },
  {
    name: '硅基流动 (SiliconFlow)',
    baseUrl: 'https://api.siliconflow.cn/v1',
    models: ['Qwen/Qwen2.5-72B-Instruct', 'deepseek-ai/DeepSeek-R1', 'deepseek-ai/DeepSeek-V3'],
  },
  {
    name: 'Gemini (OpenAI 兼容)',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    models: ['gemini-2.5-flash', 'gemini-2.5-pro'],
  },
  {
    name: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    models: ['gpt-4o-mini', 'gpt-4o', 'o3-mini'],
  },
  {
    name: '通义千问 (DashScope)',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    models: ['qwen-plus', 'qwen-max', 'qwq-plus'],
  },
  {
    name: '本地 Ollama',
    baseUrl: 'http://127.0.0.1:11434/v1',
    models: ['qwen2.5:14b', 'deepseek-r1:14b'],
  },
] as const;

export const REASONING_EFFORT_OPTIONS: Array<{
  id: ReasoningEffort;
  label: string;
  desc: string;
}> = [
  { id: 'off', label: '关闭思考', desc: '直接快速作答' },
  { id: 'low', label: '低强度', desc: '轻量推理，兼顾速度' },
  { id: 'medium', label: '中强度', desc: '平衡深度与速度' },
  { id: 'high', label: '高强度', desc: '深度严谨推导与分析' },
];

export function resolveAiEndpoint(
  ai: AiSettings,
  override?: { providerId?: string; model?: string },
): { provider: AiProviderConfig; model: string } | null {
  const providers = ai.providers || [];
  if (providers.length === 0) {
    return null;
  }
  const targetId = override?.providerId || ai.defaultProviderId;
  const provider = providers.find((p) => p.id === targetId) || providers[0];
  if (!provider) return null;

  const model =
    override?.model ||
    (override?.providerId && override.providerId !== ai.defaultProviderId
      ? provider.models[0]
      : ai.defaultModel) ||
    provider.models[0] ||
    '';

  return { provider, model };
}

export interface VerifiedVisionModelEntry {
  provider: AiProviderConfig;
  model: string;
}

/**
 * Returns all saved models explicitly verified/enabled with VL (Vision) capability.
 * Screenshot OCR strictly uses models returned by this helper.
 */
export function getVerifiedVisionModels(ai: AiSettings): VerifiedVisionModelEntry[] {
  const out: VerifiedVisionModelEntry[] = [];
  for (const provider of ai.providers || []) {
    const vlSet = new Set(provider.visionModels || []);
    for (const model of provider.models || []) {
      if (vlSet.has(model)) {
        out.push({ provider, model });
      }
    }
  }
  return out;
}

/**
 * Fetches available model IDs from an OpenAI-compatible provider's `GET /models` endpoint.
 */
export async function fetchProviderModels(provider: AiProviderConfig): Promise<string[]> {
  const baseUrl = provider.baseUrl.trim().replace(/\/+$/, '');
  if (!baseUrl) {
    throw new Error('请先填写供应商 Base URL');
  }
  const headers: Record<string, string> = {};
  if (provider.apiKey.trim()) {
    headers.Authorization = `Bearer ${provider.apiKey.trim()}`;
  }

  const res = await smartFetch(`${baseUrl}/models`, {
    method: 'GET',
    headers,
    useProxy: true,
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`获取模型列表失败（HTTP ${res.status}）：${errText.slice(0, 180)}`);
  }

  const json = (await res.json()) as {
    data?: Array<{ id?: string; name?: string }>;
    models?: Array<{ id?: string; name?: string }>;
  };

  const rawList = Array.isArray(json.data)
    ? json.data
    : Array.isArray(json.models)
      ? json.models
      : [];

  const seen = new Set<string>();
  const models: string[] = [];
  for (const item of rawList) {
    const rawId = (item?.id || item?.name || '').trim();
    if (!rawId) continue;
    // Strip Gemini "models/" prefix if returned by some compatible gateways
    const cleanId = rawId.replace(/^models\//i, '');
    if (!seen.has(cleanId)) {
      seen.add(cleanId);
      models.push(cleanId);
    }
  }

  models.sort((a, b) => a.localeCompare(b));
  return models;
}

function buildVisionChallenge() {
  const code = String(1000 + Math.floor(Math.random() * 9000));
  const canvas = document.createElement('canvas');
  canvas.width = 144;
  canvas.height = 64;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('无法创建测试图片');
  ctx.fillStyle = 'white';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = 'black';
  ctx.font = 'bold 36px monospace';
  ctx.fillText(code, 22, 45);
  return { code, url: canvas.toDataURL('image/png') };
}

/**
 * Tests whether a specific model genuinely accepts `image_url` vision requests (VL capability).
 */
export async function testModelVisionCapability(
  provider: AiProviderConfig,
  model: string,
): Promise<{ supported: boolean; message: string }> {
  const baseUrl = provider.baseUrl.trim().replace(/\/+$/, '');
  if (!baseUrl) {
    throw new Error('请先填写供应商 Base URL');
  }
  if (
    !provider.apiKey.trim() &&
    !baseUrl.includes('127.0.0.1') &&
    !baseUrl.includes('localhost')
  ) {
    throw new Error('请先填写 API Key 后再测试 VL 能力');
  }

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (provider.apiKey.trim()) {
    headers.Authorization = `Bearer ${provider.apiKey.trim()}`;
  }

  const { code, url: testImg } = buildVisionChallenge();
  const res = await smartFetch(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model: model.trim(),
      stream: false,
      max_tokens: 24,
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: 'Read the four digits in this image. Reply only with the digits.' },
            { type: 'image_url', image_url: { url: testImg } },
          ],
        },
      ],
    }),
    useProxy: true,
  });

  if (res.status === 401 || res.status === 403) {
    throw new Error(`API Key 认证失败（HTTP ${res.status}）`);
  }

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    if (
      res.status === 400 ||
      res.status === 422 ||
      /image|vision|multimodal|media|content.*array|unsupported|not.*support|unknown variant/i.test(
        errText,
      )
    ) {
      return {
        supported: false,
        message: `不支持 VL 视觉输入（HTTP ${res.status}）`,
      };
    }
    throw new Error(`测试请求异常（HTTP ${res.status}）：${errText.slice(0, 140)}`);
  }

  const json = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
    error?: { message?: string };
  };
  if (json.error?.message) {
    return { supported: false, message: json.error.message.slice(0, 120) };
  }
  const reply = (json.choices?.[0]?.message?.content || '').trim();
  if (reply !== code) {
    return { supported: false, message: '未正确识别测试图片中的数字' };
  }
  return {
    supported: true,
    message: `支持 VL 视觉识图（回复：${reply.slice(0, 24)}）`,
  };
}

function parseSseBufferText(
  rawText: string,
  onDelta: (chunk: string) => void,
  onReasoningDelta?: (chunk: string) => void,
): { content: string; reasoning: string } {
  let content = '';
  let reasoning = '';
  const lines = rawText.split(/\r?\n/);

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || !line.startsWith('data:')) continue;
    const dataStr = line.slice(5).trim();
    if (dataStr === '[DONE]') continue;
    try {
      const parsed = JSON.parse(dataStr) as {
        choices?: Array<{
          delta?: { content?: string; reasoning_content?: string };
          message?: { content?: string; reasoning_content?: string };
        }>;
      };
      const rDelta =
        parsed.choices?.[0]?.delta?.reasoning_content ||
        parsed.choices?.[0]?.message?.reasoning_content ||
        '';
      if (rDelta) {
        reasoning += rDelta;
        onReasoningDelta?.(rDelta);
      }
      const cDelta =
        parsed.choices?.[0]?.delta?.content || parsed.choices?.[0]?.message?.content || '';
      if (cDelta) {
        content += cDelta;
        onDelta(cDelta);
      }
    } catch {
      // ignore partial frames
    }
  }
  return { content, reasoning };
}

export interface StreamCompletionOptions {
  maxTokens?: number;
  providerId?: string;
  model?: string;
  reasoningEffort?: ReasoningEffort;
  onReasoningDelta?: (chunk: string) => void;
  signal?: AbortSignal;
}

/**
 * Streams chat completions from any OpenAI-compatible provider with:
 * - Multi-provider / multi-model routing
 * - Reasoning effort parameter (with graceful retry if a provider rejects `reasoning_effort`)
 * - Android CapacitorHttp buffered-SSE compatibility fallback!
 */
export async function streamChatCompletion(
  ai: AiSettings,
  messages: AiChatMessage[],
  onDelta: (chunk: string) => void,
  options: StreamCompletionOptions = {},
): Promise<{ content: string; reasoning: string }> {
  const resolved = resolveAiEndpoint(ai, {
    providerId: options.providerId,
    model: options.model,
  });
  if (!resolved) {
    throw new Error('尚未配置任何 AI 供应商，请先打开「设置 → AI 模型」添加供应商');
  }
  const { provider, model } = resolved;
  if (!model.trim()) {
    throw new Error(`供应商「${provider.name}」下尚未配置任何模型，请先在设置中添加模型`);
  }

  if (!provider.baseUrl.trim()) {
    throw new Error('请先在设置中配置 AI 供应商接口地址（Base URL）');
  }
  if (
    !provider.apiKey.trim() &&
    !provider.baseUrl.includes('127.0.0.1') &&
    !provider.baseUrl.includes('localhost')
  ) {
    throw new Error(`请先在设置中填写供应商「${provider.name}」的 API Key`);
  }

  const endpoint = `${provider.baseUrl.trim().replace(/\/+$/, '')}/chat/completions`;
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (provider.apiKey.trim()) {
    headers.Authorization = `Bearer ${provider.apiKey.trim()}`;
  }

  const effort = options.reasoningEffort ?? ai.reasoningEffort ?? 'off';

  const sendRequest = async (includeEffort: boolean): Promise<Response> => {
    options.signal?.throwIfAborted();
    const bodyObj: Record<string, unknown> = {
      model: model.trim(),
      messages,
      stream: true,
    };
    if (options.maxTokens) {
      const key = /^(?:o[134]|gpt-5)/i.test(model) ? 'max_completion_tokens' : 'max_tokens';
      bodyObj[key] = options.maxTokens;
    }
    if (includeEffort && effort !== 'off') {
      bodyObj.reasoning_effort = effort;
    } else if (!model.toLowerCase().includes('reasoner') && !/^(?:o[134]|gpt-5)/i.test(model)) {
      bodyObj.temperature = 0.3;
    }

    return smartFetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(bodyObj),
      signal: options.signal,
      useProxy: true,
    });
  };

  let res = await sendRequest(effort !== 'off');

  // If provider rejects `reasoning_effort` with HTTP 400, gracefully retry without it
  if (res.status === 400 && effort !== 'off') {
    const errPreview = await res.clone().text().catch(() => '');
    if (/reasoning_effort|unrecognized|invalid|unknown/i.test(errPreview)) {
      res = await sendRequest(false);
    }
  }

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`AI 请求失败（HTTP ${res.status}）：${errText.slice(0, 260)}`);
  }

  const contentType = (res.headers.get('content-type') || '').toLowerCase();

  // Case 1: Direct JSON response
  if (contentType.includes('application/json')) {
    const json = (await raceWithAbort(res.json(), options.signal)) as {
      choices?: Array<{ message?: { content?: string; reasoning_content?: string } }>;
    };
    if (options.signal?.aborted) throw createAbortError();
    const reasoning = json.choices?.[0]?.message?.reasoning_content || '';
    const content = json.choices?.[0]?.message?.content || '';
    if (reasoning) options.onReasoningDelta?.(reasoning);
    if (content) onDelta(content);
    return { content, reasoning };
  }

  // Case 2: Buffered SSE fallback (critical for Android CapacitorHttp WebView!)
  if (!res.body || typeof res.body.getReader !== 'function') {
    const rawText = await raceWithAbort(res.text(), options.signal);
    if (options.signal?.aborted) throw createAbortError();
    if (rawText.trim().startsWith('{')) {
      try {
        const json = JSON.parse(rawText) as {
          choices?: Array<{ message?: { content?: string; reasoning_content?: string } }>;
        };
        const reasoning = json.choices?.[0]?.message?.reasoning_content || '';
        const content = json.choices?.[0]?.message?.content || '';
        if (reasoning) options.onReasoningDelta?.(reasoning);
        if (content) onDelta(content);
        return { content, reasoning };
      } catch {
        // fall through to SSE text parse
      }
    }
    return parseSseBufferText(rawText, onDelta, options.onReasoningDelta);
  }

  // Case 3: Real streaming SSE
  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let fullContent = '';
  let fullReasoning = '';

  const onAbortStream = () => {
    void reader.cancel().catch(() => {});
  };
  options.signal?.addEventListener('abort', onAbortStream, { once: true });

  try {
    while (true) {
      if (options.signal?.aborted) throw createAbortError();
      const { done, value } = await raceWithAbort(reader.read(), options.signal);
      if (options.signal?.aborted) throw createAbortError();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() || '';

      const chunkParsed = parseSseBufferText(
        lines.join('\n'),
        (c) => {
          if (options.signal?.aborted) return;
          fullContent += c;
          onDelta(c);
        },
        (r) => {
          if (options.signal?.aborted) return;
          fullReasoning += r;
          options.onReasoningDelta?.(r);
        },
      );
      void chunkParsed;
    }

    if (buffer.trim() && !options.signal?.aborted) {
      parseSseBufferText(
        buffer,
        (c) => {
          fullContent += c;
          onDelta(c);
        },
        (r) => {
          fullReasoning += r;
          options.onReasoningDelta?.(r);
        },
      );
    }

    return { content: fullContent, reasoning: fullReasoning };
  } finally {
    options.signal?.removeEventListener('abort', onAbortStream);
    try {
      reader.releaseLock();
    } catch {
      // ignore
    }
  }
}

export async function translateTextStream(
  ai: AiSettings,
  text: string,
  context: { paperTitle?: string; mode: 'word' | 'paragraph' },
  onDelta: (chunk: string) => void,
  signal?: AbortSignal,
): Promise<string> {
  const targetLang = ai.targetLang || '简体中文';
  const systemPrompt =
    context.mode === 'word'
      ? `你是专业学术论文翻译助手。请将用户划选的学术词汇或短句精准翻译为${targetLang}。如果是专业术语，请先给出精准中文译名，再用1-2句话简明解释其在论文语境中的含义；如果是完整句子，直接给出流畅准确的学术译文。不要输出多余寒暄。`
      : `你是专业学术论文翻译助手。请将以下学术论文段落准确、流畅地翻译为${targetLang}。保留专有名词缩写、引用编号（如 [1]）和数学符号，只输出译文正文，不要额外解释。`;

  const userContent = context.paperTitle
    ? `论文标题：《${context.paperTitle}》\n\n请翻译以下内容：\n${text}`
    : text;

  const res = await streamChatCompletion(
    ai,
    [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userContent },
    ],
    onDelta,
    { reasoningEffort: 'off', signal },
  );
  return res.content;
}

/**
 * Multimodal Vision screenshot translation via OpenAI-compatible `image_url` content parts.
 * Ideal for scanned PDFs, formulas, tables, figure captions, and complex multi-column layouts.
 */
export async function translateScreenshotWithAiStream(
  ai: AiSettings,
  imageDataUrl: string,
  context: {
    paperTitle?: string;
    extractedTextHint?: string;
    providerId?: string;
    model?: string;
  },
  onDelta: (chunk: string) => void,
  signal?: AbortSignal,
): Promise<string> {
  // Strictly enforce VL-only models for Screenshot OCR
  const vlEntries = getVerifiedVisionModels(ai);
  if (vlEntries.length === 0) {
    throw new Error(
      '尚未检测到具备 VL（视觉识图）能力的模型。截图 OCR 仅允许使用已验证 VL 能力的模型，请前往「设置 → AI 模型」获取模型并完成 VL 测试。',
    );
  }
  const matchedVl =
    vlEntries.find(
      (e) =>
        (!context.providerId || e.provider.id === context.providerId) &&
        (!context.model || e.model === context.model),
    ) || vlEntries[0];

  const targetLang = ai.targetLang || '简体中文';
  const systemPrompt = `你是专业学术论文截图识图翻译助手。请仔细识别用户截取的 PDF 论文图片内容（包括正文、图表标注、表格或公式说明），忽略原文排版换行符，给出精准、通顺的${targetLang}学术译文。若包含公式或关键专有名词，请保留核心符号/缩写。只输出译文结果（如有表格可用简洁 Markdown 呈现），不要寒暄。`;

  const hintText = context.extractedTextHint?.trim()
    ? `\n（附：该区域 PDF 文本层参考提取，可能不完整，请以图片实际画面为准：\n${context.extractedTextHint.slice(0, 1200)}）`
    : '';
  const userText = `${
    context.paperTitle ? `论文标题：《${context.paperTitle}》\n` : ''
  }请识别并翻译这张 PDF 论文截图中的内容：${hintText}`;

  const res = await streamChatCompletion(
    ai,
    [
      { role: 'system', content: systemPrompt },
      {
        role: 'user',
        content: [
          { type: 'text', text: userText },
          { type: 'image_url', image_url: { url: imageDataUrl } },
        ],
      },
    ],
    onDelta,
    {
      providerId: matchedVl.provider.id,
      model: matchedVl.model,
      reasoningEffort: 'off',
      signal,
    },
  );
  return res.content;
}
