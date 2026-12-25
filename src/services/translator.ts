import type { AppSettings, TranslatorEngine } from '../types';
import { smartFetch } from './http';
import { translateTextStream } from './ai';
import { normalizePdfText } from '../utils/textNormalize';

export interface TranslatorEngineMeta {
  id: TranslatorEngine;
  name: string;
  desc: string;
  needsKey: boolean;
}

export const TRANSLATOR_ENGINES: TranslatorEngineMeta[] = [
  {
    id: 'bing',
    name: 'Bing 微软翻译（推荐·免Key）',
    desc: '与 Zotero Translate 插件同款免费微软引擎，国内直连速度快、学术英文准确',
    needsKey: false,
  },
  {
    id: 'google',
    name: 'Google 翻译（免Key）',
    desc: 'Zotero Translate 默认引擎，需网络可访问 Google 翻译',
    needsKey: false,
  },
  {
    id: 'niutrans',
    name: '小牛翻译（NiuTrans）',
    desc: 'Zotero 插件热门引擎，国内稳定，每日免费 20 万字符',
    needsKey: true,
  },
  {
    id: 'deepl',
    name: 'DeepL / DeepLX',
    desc: '支持官方 DeepL API 或自建 DeepLX 接口地址，学术润色极佳',
    needsKey: false,
  },
  {
    id: 'caiyun',
    name: '彩云小译',
    desc: '科技文献与长句语序优化出色，需彩云小译 Token',
    needsKey: true,
  },
  {
    id: 'custom',
    name: '自定义翻译服务 / 插件桥接',
    desc: '对接自建翻译接口或本地 Zotero 翻译代理（POST JSON { text, to }）',
    needsKey: false,
  },
  {
    id: 'ai',
    name: 'AI 大模型翻译',
    desc: '使用下方配置的 DeepSeek / Gemini / OpenAI 模型流式翻译',
    needsKey: true,
  },
];

function normalizeBingTargetLang(targetLang: string): string {
  const raw = (targetLang || '').trim();
  if (!raw) return 'zh-Hans';
  const lower = raw.toLowerCase();
  if (lower === 'zh' || lower === 'zh-cn' || lower === 'zh-hans') return 'zh-Hans';
  if (lower === 'zh-tw' || lower === 'zh-hk' || lower === 'zh-hant') return 'zh-Hant';
  return raw;
}

function splitTextForBing(text: string, maxChars = 2000): string[] {
  if (text.length <= maxChars) return [text];

  const chunks: string[] = [];
  let start = 0;
  const minCut = Math.floor(maxChars * 0.3);

  while (start < text.length) {
    if (text.length - start <= maxChars) {
      chunks.push(text.slice(start));
      break;
    }

    const slice = text.slice(start, start + maxChars);
    let cut = Math.max(
      slice.lastIndexOf('\n'),
      slice.lastIndexOf('. '),
      slice.lastIndexOf('? '),
      slice.lastIndexOf('! '),
      slice.lastIndexOf('。'),
      slice.lastIndexOf('？'),
      slice.lastIndexOf('！'),
    );

    if (cut > minCut) {
      cut += 1;
    } else {
      const spaceCut = slice.lastIndexOf(' ');
      cut = spaceCut > minCut ? spaceCut + 1 : maxChars;
    }

    chunks.push(text.slice(start, start + cut));
    start += cut;
  }

  return chunks;
}

/**
 * Microsoft Edge built-in keyless translation endpoint
 * (aligned with latest zotero-pdf-translate after /translate/auth retirement).
 */
async function translateViaBing(
  text: string,
  targetLang: string,
  signal?: AbortSignal,
): Promise<string> {
  const to = normalizeBingTargetLang(targetLang);
  const url = `https://edge.microsoft.com/translate/translatetext?from=&to=${encodeURIComponent(to)}&isEnterpriseClient=false`;
  const chunks = splitTextForBing(text);
  const translatedChunks: string[] = [];

  for (const chunk of chunks) {
    const res = await smartFetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify([chunk]),
      signal,
      useProxy: true,
    });

    if (!res.ok) {
      if (res.status === 429) {
        throw new Error('Bing 翻译请求过于频繁（HTTP 429），请稍后重试或切换其他引擎');
      }
      throw new Error(`Bing 翻译失败（HTTP ${res.status}）`);
    }

    const raw = await res.text();
    let json: Array<{ translations?: Array<{ text?: string }> }>;
    try {
      json = JSON.parse(raw) as Array<{ translations?: Array<{ text?: string }> }>;
    } catch {
      throw new Error('Bing 返回内容解析失败');
    }
    const out = Array.isArray(json)
      ? json.map((item) => item?.translations?.[0]?.text || '').join('')
      : '';
    if (!out) throw new Error('Bing 未返回译文');
    translatedChunks.push(out);
  }

  return translatedChunks.join('');
}

async function translateViaGoogle(
  text: string,
  targetLang: string,
  signal?: AbortSignal,
): Promise<string> {
  const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${encodeURIComponent(
    targetLang || 'zh-CN',
  )}&dt=t&q=${encodeURIComponent(text)}`;
  const res = await smartFetch(url, {
    method: 'GET',
    signal,
    useProxy: true,
  });
  if (!res.ok) {
    throw new Error(`Google 翻译失败（HTTP ${res.status}），若无法连接 Google 请切换 Bing 或小牛翻译`);
  }
  const json = (await res.json()) as unknown[];
  const segments = Array.isArray(json?.[0]) ? (json[0] as unknown[][]) : [];
  const merged = segments
    .map((seg) => (typeof seg?.[0] === 'string' ? seg[0] : ''))
    .join('')
    .trim();
  if (!merged) throw new Error('Google 翻译未返回内容');
  return merged;
}

async function translateViaNiuTrans(
  text: string,
  targetLang: string,
  apiKey: string,
  signal?: AbortSignal,
): Promise<string> {
  if (!apiKey.trim()) {
    throw new Error('请先在设置中填写小牛翻译 API Key');
  }
  const to = targetLang.startsWith('zh') ? 'zh' : targetLang;
  const res = await smartFetch('https://api.niutrans.com/NiuTransServer/translation', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: 'auto',
      to,
      apikey: apiKey.trim(),
      src_text: text,
    }),
    signal,
    useProxy: true,
  });
  if (!res.ok) {
    throw new Error(`小牛翻译请求失败（HTTP ${res.status}）`);
  }
  const json = (await res.json()) as { tgt_text?: string; error_msg?: string };
  if (json.error_msg) {
    throw new Error(`小牛翻译错误：${json.error_msg}`);
  }
  return json.tgt_text || '';
}

async function translateViaDeepL(
  text: string,
  targetLang: string,
  apiKey: string,
  endpoint: string,
  signal?: AbortSignal,
): Promise<string> {
  const url = (endpoint || 'https://api-free.deepl.com/v2/translate').trim();
  const isOfficial = url.includes('deepl.com');
  const to = targetLang.startsWith('zh') ? 'ZH' : targetLang.toUpperCase();

  if (isOfficial) {
    if (!apiKey.trim()) throw new Error('官方 DeepL 接口需要填写 Auth Key（或改填自建 DeepLX 地址）');
    const res = await smartFetch(url, {
      method: 'POST',
      headers: {
        Authorization: `DeepL-Auth-Key ${apiKey.trim()}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ text: [text], target_lang: to }),
      signal,
      useProxy: true,
    });
    if (!res.ok) throw new Error(`DeepL 翻译失败（HTTP ${res.status}）`);
    const json = (await res.json()) as { translations?: Array<{ text?: string }> };
    return json.translations?.[0]?.text || '';
  }

  // DeepLX compatible JSON endpoint
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (apiKey.trim()) headers.Authorization = `Bearer ${apiKey.trim()}`;
  const res = await smartFetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify({ text, source_lang: 'auto', target_lang: to }),
    signal,
    useProxy: true,
  });
  if (!res.ok) throw new Error(`DeepLX 翻译失败（HTTP ${res.status}）`);
  const json = (await res.json()) as { data?: string; translations?: Array<{ text?: string }> };
  return json.data || json.translations?.[0]?.text || '';
}

async function translateViaCaiyun(
  text: string,
  token: string,
  signal?: AbortSignal,
): Promise<string> {
  if (!token.trim()) {
    throw new Error('请先在设置中填写彩云小译 Token');
  }
  const res = await smartFetch('https://api.interpreter.caiyunai.com/v1/translator', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-authorization': `token ${token.trim()}`,
    },
    body: JSON.stringify({
      source: [text],
      trans_type: 'auto2zh',
      request_id: `zotink_${Date.now()}`,
      detect: true,
    }),
    signal,
    useProxy: true,
  });
  if (!res.ok) throw new Error(`彩云小译失败（HTTP ${res.status}）`);
  const json = (await res.json()) as { target?: string[] };
  return json.target?.[0] || '';
}

async function translateViaCustom(
  text: string,
  targetLang: string,
  url: string,
  signal?: AbortSignal,
): Promise<string> {
  if (!url.trim()) {
    throw new Error('请先在设置中填写自定义翻译服务地址');
  }
  const res = await smartFetch(url.trim(), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      text,
      q: text,
      from: 'auto',
      to: targetLang || 'zh-CN',
      target_lang: targetLang || 'zh-CN',
    }),
    signal,
    useProxy: true,
  });
  if (!res.ok) throw new Error(`自定义翻译接口失败（HTTP ${res.status}）`);
  const json = (await res.json()) as Record<string, unknown>;
  const candidates = [
    json.translation,
    json.result,
    json.data,
    json.tgt_text,
    json.text,
    (json.translations as Array<{ text?: string }> | undefined)?.[0]?.text,
  ];
  const hit = candidates.find((c) => typeof c === 'string' && c.trim().length > 0);
  if (typeof hit === 'string') return hit;
  throw new Error('自定义翻译接口返回格式无法识别（需包含 translation / data / result 字段）');
}

/**
 * Unified translation dispatcher: defaults to Zotero-Translate-compatible fast engines
 * (Bing / Google / NiuTrans / DeepL / Caiyun / Custom) and also supports AI LLM fallback.
 */
export async function translateWithPlugin(
  settings: AppSettings,
  text: string,
  options: {
    paperTitle?: string;
    mode?: 'word' | 'paragraph';
    overrideEngine?: TranslatorEngine;
    onDelta?: (chunk: string) => void;
    signal?: AbortSignal;
  } = {},
): Promise<{ translation: string; engine: TranslatorEngine }> {
  const cleanText = normalizePdfText(text);
  if (!cleanText) return { translation: '', engine: settings.translator.engine };

  const engine = options.overrideEngine || settings.translator.engine || 'bing';
  const tr = settings.translator;

  if (engine === 'ai') {
    const out = await translateTextStream(
      settings.ai,
      cleanText,
      { paperTitle: options.paperTitle, mode: options.mode || 'word' },
      (chunk) => options.onDelta?.(chunk),
      options.signal,
    );
    return { translation: out, engine };
  }

  let result = '';
  switch (engine) {
    case 'bing':
      result = await translateViaBing(cleanText, tr.targetLang, options.signal);
      break;
    case 'google':
      result = await translateViaGoogle(cleanText, tr.targetLang, options.signal);
      break;
    case 'niutrans':
      result = await translateViaNiuTrans(cleanText, tr.targetLang, tr.niutransKey, options.signal);
      break;
    case 'deepl':
      result = await translateViaDeepL(
        cleanText,
        tr.targetLang,
        tr.deeplKey,
        tr.deeplEndpoint,
        options.signal,
      );
      break;
    case 'caiyun':
      result = await translateViaCaiyun(cleanText, tr.caiyunToken, options.signal);
      break;
    case 'custom':
      result = await translateViaCustom(cleanText, tr.targetLang, tr.customUrl, options.signal);
      break;
  }

  if (result) {
    options.onDelta?.(result);
  }
  return { translation: result, engine };
}
