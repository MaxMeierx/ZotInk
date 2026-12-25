import type { JournalRankInfo } from '../types';
import { smartFetch } from './http';
import { putJournalRank } from './db';

export function normalizePublicationName(name: string): string {
  return (name || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

export const EASYSCHOLAR_FIELD_LABELS: Array<{ key: keyof JournalRankInfo; label: string }> = [
  { key: 'sciif', label: '影响因子 (IF)' },
  { key: 'scif5', label: '5年影响因子' },
  { key: 'sci', label: 'JCR 分区' },
  { key: 'jci', label: 'JCI 指数' },
  { key: 'sciUp', label: '中科院升级版' },
  { key: 'sciUpTop', label: '中科院 TOP' },
  { key: 'sciUpSmall', label: '中科院小类' },
  { key: 'sciBase', label: '中科院基础版' },
  { key: 'ccf', label: 'CCF 分级' },
  { key: 'eii', label: 'EI 收录' },
  { key: 'esi', label: 'ESI 学科' },
  { key: 'cpu', label: '学科一流' },
  { key: 'xr', label: 'XR 分区' },
  { key: 'xrTop', label: 'XR TOP' },
  { key: 'xrSmall', label: 'XR 小类' },
  { key: 'pku', label: '北大核心' },
  { key: 'cssci', label: 'CSSCI' },
  { key: 'cscd', label: 'CSCD' },
];

/**
 * Fetches publication rank metadata (sciif, sci, sciUp, sciUpTop, scif5, jci, eii, esi, ccf...)
 * from EasyScholar OpenAPI using the user's EasyScholar SecretKey and caches it in IndexedDB.
 */
export async function fetchEasyScholarRank(
  secretKey: string,
  publicationTitle: string,
): Promise<JournalRankInfo | null> {
  const key = secretKey.trim();
  const pub = publicationTitle.trim();
  if (!key || !pub) return null;

  const url = `https://www.easyscholar.cc/open/getPublicationRank?secretKey=${encodeURIComponent(
    key,
  )}&publicationName=${encodeURIComponent(pub)}`;

  const res = await smartFetch(url, {
    method: 'GET',
    useProxy: true,
  });

  if (!res.ok) {
    throw new Error(`EasyScholar 查询失败（HTTP ${res.status}）`);
  }

  const json = (await res.json()) as {
    code?: number;
    msg?: string;
    data?: {
      officialRank?: {
        all?: Record<string, string>;
        select?: Record<string, string>;
      };
    };
  };

  if (json.code !== 200) {
    throw new Error(json.msg || `EasyScholar 返回错误（code: ${json.code}）`);
  }

  const rawRank: Record<string, string> = {
    ...(json.data?.officialRank?.all || {}),
    ...(json.data?.officialRank?.select || {}),
  };

  const normKey = normalizePublicationName(pub);
  const info: JournalRankInfo = {
    publicationName: normKey,
    sciif: rawRank.sciif || undefined,
    scif5: rawRank.sciif5 || rawRank.scif5 || undefined,
    sci: rawRank.sci || undefined,
    sciUp: rawRank.sciUp || undefined,
    sciUpTop: rawRank.sciUpTop || undefined,
    sciUpSmall: rawRank.sciUpSmall || undefined,
    sciBase: rawRank.sciBase || undefined,
    jci: rawRank.jci || undefined,
    eii: rawRank.eii || rawRank.ei || undefined,
    esi: rawRank.esi || undefined,
    cpu: rawRank.cpu || undefined,
    ccf: rawRank.ccf || undefined,
    pku: rawRank.pku || undefined,
    cssci: rawRank.cssci || undefined,
    cscd: rawRank.cscd || undefined,
    xr: rawRank.xr || undefined,
    xrTop: rawRank.xrTop || undefined,
    xrSmall: rawRank.xrSmall || undefined,
    raw: rawRank,
    updatedAt: Date.now(),
  };

  await putJournalRank(info);
  return info;
}
