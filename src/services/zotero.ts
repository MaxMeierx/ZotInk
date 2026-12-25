import { marked } from 'marked';
import DOMPurify from 'dompurify';
import TurndownService from 'turndown';
import type {
  AnnotationPosition,
  AppSettings,
  JournalBadge,
  JournalRankInfo,
  PaperAnnotation,
  PaperNote,
  ReadingProgress,
  ZoteroCollection,
  ZoteroCreator,
  ZoteroItem,
} from '../types';
import {
  deleteAnnotationLocal,
  getAllAnnotations,
  getAllItems,
  getNotesByParent,
  putAnnotation,
  putCollections,
  putItems,
  putNote,
  saveSettings,
} from './db';
import { smartFetch } from './http';
import { uploadAttachmentToWebDav } from './webdav';

const ZOTERO_API_BASE = 'https://api.zotero.org';

const turndown = new TurndownService({
  headingStyle: 'atx',
  codeBlockStyle: 'fenced',
});

export function htmlToMarkdown(html: string): string {
  try {
    return turndown.turndown(html || '').trim();
  } catch {
    return html || '';
  }
}

export function markdownToZoteroHtml(md: string): string {
  const rendered = marked.parse(md || '', { async: false, gfm: true, breaks: true }) as string;
  const clean = DOMPurify.sanitize(rendered, {
    ADD_DATA_URI_TAGS: ['img'],
  });
  return `<div data-schema-version="9">${clean}</div>`;
}

function extractTitleTranslationFromExtra(extra: string): string | undefined {
  if (!extra) return undefined;
  const lines = extra.split(/\r?\n/);
  for (const line of lines) {
    const m = line.match(/^\s*(?:titleTranslation|Tex\.titleTranslation|翻译标题|中文标题)\s*[:=]\s*(.+)\s*$/i);
    if (m && m[1]?.trim()) {
      return m[1].trim();
    }
  }
  return undefined;
}

function upsertTitleTranslationInExtra(extra: string, translatedTitle: string): string {
  const cleanVal = translatedTitle.replace(/\r?\n/g, ' ').trim();
  const lines = (extra || '').split(/\r?\n/).filter((l) => l.length > 0);
  let replaced = false;
  const updated = lines.map((line) => {
    if (/^\s*(?:titleTranslation|Tex\.titleTranslation)\s*[:=]/i.test(line)) {
      replaced = true;
      return `titleTranslation: ${cleanVal}`;
    }
    return line;
  });
  if (!replaced) {
    updated.push(`titleTranslation: ${cleanVal}`);
  }
  return updated.join('\n');
}

export function formatDisplayTag(tag: string): string {
  return (tag || '').replace(/^#+/, '').trim();
}

/**
 * Extracts Impact Factor (IF), CAS/JCR Partition, CCF rank, and core journal indexes
 * from BOTH Zotero item fields (tags / extra / callNumber / archiveLocation) AND
 * cached EasyScholar publication rank data (sciif, sci, sciUp, sciUpTop, scif5, jci, eii, esi, etc.).
 */
export function extractJournalBadges(
  item: ZoteroItem,
  cachedRank?: JournalRankInfo,
): {
  badges: JournalBadge[];
  matchedRawTags: Set<string>;
  rankDetails: Record<string, string>;
} {
  const badges: JournalBadge[] = [];
  const seen = new Set<string>();
  const matchedRawTags = new Set<string>();
  const rankDetails: Record<string, string> = {};

  const addBadge = (label: string, kind: JournalBadge['kind']) => {
    const clean = label.trim();
    if (!clean) return;
    const key = clean.toUpperCase();
    if (seen.has(key)) return;
    seen.add(key);
    badges.push({ label: clean, kind });
  };

  // 0. Merge EasyScholar cached API rank if available
  if (cachedRank) {
    if (cachedRank.sciUp) {
      addBadge(cachedRank.sciUp, 'cas');
      rankDetails.sciUp = cachedRank.sciUp;
    } else if (cachedRank.sciBase) {
      addBadge(cachedRank.sciBase, 'cas');
      rankDetails.sciBase = cachedRank.sciBase;
    }
    if (cachedRank.sciUpTop) {
      addBadge(cachedRank.sciUpTop, 'cas');
      rankDetails.sciUpTop = cachedRank.sciUpTop;
    }
    if (cachedRank.sci) {
      addBadge(/^Q[1-4]$/i.test(cachedRank.sci) ? `JCR ${cachedRank.sci.toUpperCase()}` : cachedRank.sci, 'jcr');
      rankDetails.sci = cachedRank.sci;
    }
    if (cachedRank.sciif) {
      addBadge(`IF ${cachedRank.sciif}`, 'if');
      rankDetails.sciif = cachedRank.sciif;
    }
    if (cachedRank.scif5) rankDetails.scif5 = cachedRank.scif5;
    if (cachedRank.jci) rankDetails.jci = cachedRank.jci;
    if (cachedRank.sciUpSmall) rankDetails.sciUpSmall = cachedRank.sciUpSmall;
    if (cachedRank.ccf) {
      addBadge(/^CCF/i.test(cachedRank.ccf) ? cachedRank.ccf : `CCF-${cachedRank.ccf}`, 'ccf');
      rankDetails.ccf = cachedRank.ccf;
    }
    if (cachedRank.eii) {
      addBadge(cachedRank.eii, 'index');
      rankDetails.eii = cachedRank.eii;
    }
    if (cachedRank.esi) rankDetails.esi = cachedRank.esi;
    if (cachedRank.cpu) rankDetails.cpu = cachedRank.cpu;
    if (cachedRank.xr) rankDetails.xr = cachedRank.xr;
    if (cachedRank.xrTop) rankDetails.xrTop = cachedRank.xrTop;
    if (cachedRank.xrSmall) rankDetails.xrSmall = cachedRank.xrSmall;
    if (cachedRank.pku) {
      addBadge(cachedRank.pku, 'index');
      rankDetails.pku = cachedRank.pku;
    }
    if (cachedRank.cssci) {
      addBadge(cachedRank.cssci, 'index');
      rankDetails.cssci = cachedRank.cssci;
    }
    if (cachedRank.cscd) {
      addBadge(cachedRank.cscd, 'index');
      rankDetails.cscd = cachedRank.cscd;
    }
  }

  // 1. Inspect Zotero tags (supports EasyScholar / Ethereal Style / GreenFrog tags!)
  for (const rawTag of item.tags || []) {
    const t = formatDisplayTag(rawTag);
    if (!t) continue;

    // EasyScholar `key:value` tag format (e.g. sciif:18.0, sci:Q1, sciUp:医学1区, sciUpTop:医学TOP, eii:EI, jci:3.72, scif5:19.7)
    const kv = t.match(/^(sciif5?|scif5|sciUpTop|sciUpSmall|sciUp|sciBase|sci|jci|eii|esi|cpu|xrTop|xrSmall|xr|ccf|pku|cssci|cscd)\s*[:=：]+\s*(.+)$/i);
    if (kv) {
      const k = kv[1].toLowerCase();
      const v = kv[2].trim();
      if (v) {
        rankDetails[kv[1]] = v;
        if (k === 'sciif') addBadge(`IF ${v}`, 'if');
        else if (k === 'sci') addBadge(/^Q[1-4]$/i.test(v) ? `JCR ${v.toUpperCase()}` : v, 'jcr');
        else if (k === 'sciup' || k === 'scibase' || k === 'sciuptop' || k === 'xrtop') addBadge(v, 'cas');
        else if (k === 'ccf') addBadge(/^CCF/i.test(v) ? v : `CCF-${v}`, 'ccf');
        else if (k === 'eii' || k === 'pku' || k === 'cssci' || k === 'cscd') addBadge(v, 'index');
        matchedRawTags.add(rawTag);
        continue;
      }
    }

    // Impact Factor tag: IF:12.3 / IF=12.3 / IF 12.3 / 影响因子:12.3
    const ifMatch = t.match(/^(?:SCI\s*)?(?:IF|影响因子|sciif)\s*[:=：]?\s*(\d+(?:\.\d+)?)(?:\s*\(\d{4}\))?$/i);
    if (ifMatch) {
      addBadge(`IF ${ifMatch[1]}`, 'if');
      rankDetails.sciif = ifMatch[1];
      matchedRawTags.add(rawTag);
      continue;
    }

    // CCF rank: CCF-A / CCF A / CCF_B / CCF C
    const ccfMatch = t.match(/^CCF[\s\-_:]*(A|B|C)$/i);
    if (ccfMatch) {
      addBadge(`CCF-${ccfMatch[1].toUpperCase()}`, 'ccf');
      rankDetails.ccf = `CCF-${ccfMatch[1].toUpperCase()}`;
      matchedRawTags.add(rawTag);
      continue;
    }

    // CAS (中科院) partition: 医学1区 / 医学TOP / 中科院1区 / 中科院一区Top / SCI一区 / 1区Top
    const casMatch = t.match(
      /^(?:(?:中科院|CAS|SCI|升级版|基础版)[\s\-_:]*)?([\u4e00-\u9fa5]{0,8}?)([1-4一二三四])\s*区(?:[\s\-_]*(Top))?$/i,
    );
    if (casMatch) {
      const discipline = casMatch[1] || '';
      const zoneMap: Record<string, string> = { '1': '1', '2': '2', '3': '3', '4': '4', 一: '1', 二: '2', 三: '3', 四: '4' };
      const z = zoneMap[casMatch[2]] || casMatch[2];
      const top = casMatch[3] || /top/i.test(t) ? ' Top' : '';
      const label = discipline ? `${discipline}${z}区${top}` : `中科院${z}区${top}`;
      addBadge(label, 'cas');
      matchedRawTags.add(rawTag);
      continue;
    }

    // Discipline TOP tag like 医学TOP / 计算机TOP
    if (/^[\u4e00-\u9fa5]{2,8}TOP$/i.test(t)) {
      addBadge(t.toUpperCase(), 'cas');
      matchedRawTags.add(rawTag);
      continue;
    }

    // JCR Quartile: Q1 / JCR Q1 / JCR-Q2 / SCI Q1 / SSCI Q1
    const jcrMatch = t.match(/^(?:JCR|SCI|SSCI)?[\s\-_:]*(Q[1-4])$/i);
    if (jcrMatch) {
      addBadge(`JCR ${jcrMatch[1].toUpperCase()}`, 'jcr');
      rankDetails.sci = jcrMatch[1].toUpperCase();
      matchedRawTags.add(rawTag);
      continue;
    }

    // Core Indexes
    if (/^(SCI|SCIE|SSCI|EI|AHCI|CSSCI|CSCD|北大核心|南大核心|卓越期刊|Top)$/i.test(t)) {
      addBadge(t.toUpperCase() === 'TOP' ? 'Top' : t, 'index');
      matchedRawTags.add(rawTag);
    }
  }

  // 2. Inspect `extra`, `callNumber`, `archiveLocation`, `rights` fields
  const raw = item.rawData || {};
  const metaChunks = [
    item.extra || '',
    item.callNumber || (typeof raw.callNumber === 'string' ? raw.callNumber : ''),
    typeof raw.archiveLocation === 'string' ? raw.archiveLocation : '',
    typeof raw.rights === 'string' ? raw.rights : '',
  ].filter(Boolean);

  const combinedText = metaChunks.join('\n');
  if (combinedText) {
    const lines = combinedText.split(/\r?\n/);
    for (const rawLine of lines) {
      const line = rawLine.replace(/^[√✓•\-\s]+/, '').trim();
      if (!line) continue;

      const kv = line.match(
        /^(sciif5?|scif5|sciUpTop|sciUpSmall|sciUp|sciBase|sci|jci|eii|esi|cpu|xrTop|xrSmall|xr|ccf|pku|cssci|cscd)\s*[:=：]+\s*(.+)$/i,
      );
      if (kv) {
        const k = kv[1].toLowerCase();
        const v = kv[2].trim();
        if (v) {
          rankDetails[kv[1]] = v;
          if (k === 'sciif') addBadge(`IF ${v}`, 'if');
          else if (k === 'sci') addBadge(/^Q[1-4]$/i.test(v) ? `JCR ${v.toUpperCase()}` : v, 'jcr');
          else if (k === 'sciup' || k === 'scibase' || k === 'sciuptop' || k === 'xrtop') addBadge(v, 'cas');
          else if (k === 'ccf') addBadge(/^CCF/i.test(v) ? v : `CCF-${v}`, 'ccf');
          else if (k === 'eii' || k === 'pku' || k === 'cssci' || k === 'cscd') addBadge(v, 'index');
          continue;
        }
      }

      const mIf = line.match(/(?:^|\b)(?:IF|sciif|Impact\s*Factor|影响因子)\s*[:=：]\s*(\d+(?:\.\d+)?)/i);
      if (mIf) {
        addBadge(`IF ${mIf[1]}`, 'if');
        rankDetails.sciif = mIf[1];
      }

      const mCcf = line.match(/(?:^|\b)CCF\s*[:=\-：]?\s*(A|B|C)\b/i);
      if (mCcf) {
        addBadge(`CCF-${mCcf[1].toUpperCase()}`, 'ccf');
        rankDetails.ccf = `CCF-${mCcf[1].toUpperCase()}`;
      }

      const mCas = line.match(/(?:中科院|CAS|sciUp|sciBase)\s*[:=：]?\s*([\u4e00-\u9fa5]{0,8}?)([1-4一二三四])\s*区?(?:\s*(Top))?/i);
      if (mCas) {
        const zoneMap: Record<string, string> = { '1': '1', '2': '2', '3': '3', '4': '4', 一: '1', 二: '2', 三: '3', 四: '4' };
        const z = zoneMap[mCas[2]] || mCas[2];
        const disc = mCas[1] || '';
        const top = mCas[3] || /top/i.test(line) ? ' Top' : '';
        addBadge(disc ? `${disc}${z}区${top}` : `中科院${z}区${top}`, 'cas');
      }

      const mJcr = line.match(/(?:JCR|sci|ssci)\s*[:=\-：]?\s*(Q[1-4])\b/i);
      if (mJcr) {
        addBadge(`JCR ${mJcr[1].toUpperCase()}`, 'jcr');
        rankDetails.sci = mJcr[1].toUpperCase();
      }
    }
  }

  const order: Record<JournalBadge['kind'], number> = { cas: 0, ccf: 1, jcr: 2, if: 3, index: 4 };
  badges.sort((a, b) => order[a.kind] - order[b.kind]);

  return { badges, matchedRawTags, rankDetails };
}

function zoteroHeaders(apiKey: string, extra: Record<string, string> = {}): Record<string, string> {
  return {
    'Zotero-API-Key': apiKey.trim(),
    'Zotero-API-Version': '3',
    ...extra,
  };
}

export async function verifyZoteroApiKey(
  apiKey: string,
): Promise<{ userId: string; username: string; writeAccess: boolean }> {
  const res = await smartFetch(`${ZOTERO_API_BASE}/keys/current`, {
    method: 'GET',
    headers: zoteroHeaders(apiKey),
    useProxy: true,
  });
  if (!res.ok) {
    throw new Error(`Zotero API Key 验证失败（HTTP ${res.status}），请检查 Key 是否正确`);
  }
  const data = (await res.json()) as {
    userID: number;
    username: string;
    access?: { user?: { library?: boolean; notes?: boolean; write?: boolean } };
  };
  return {
    userId: String(data.userID),
    username: data.username || String(data.userID),
    writeAccess: Boolean(data.access?.user?.write),
  };
}

function buildSortIndex(pageIndex: number, pos: AnnotationPosition): string {
  const p = String(Math.max(0, pageIndex)).padStart(5, '0');
  let yHint = 0;
  if (pos.rects && pos.rects.length > 0) {
    yHint = Math.max(0, Math.round(1000 - (pos.rects[0][1] || 0)));
  } else if (pos.paths && pos.paths.length > 0 && pos.paths[0].length >= 2) {
    yHint = Math.max(0, Math.round(1000 - (pos.paths[0][1] || 0)));
  }
  return `${p}|${String(yHint).padStart(6, '0')}|00000`;
}

interface ZoteroRawItem {
  key: string;
  version: number;
  data: Record<string, unknown>;
}

/**
 * Full or incremental library sync from Zotero Web API v3.
 * Syncs collections, papers, PDF attachments, native annotations, and child notes.
 */
export async function syncZoteroLibrary(
  settings: AppSettings,
  onProgress?: (msg: string) => void,
  forceFull = false,
): Promise<{ itemCount: number; newVersion: number }> {
  const { apiKey } = settings.zotero;
  let { userId } = settings.zotero;
  if (!apiKey) {
    throw new Error('请先在设置中填写 Zotero API Key');
  }
  if (!userId) {
    onProgress?.('正在验证 Zotero 账号...');
    const info = await verifyZoteroApiKey(apiKey);
    userId = info.userId;
    settings.zotero.userId = info.userId;
    settings.zotero.username = info.username;
  }

  // 1. Sync collections
  onProgress?.('正在同步文献分类目录...');
  const collections: ZoteroCollection[] = [];
  let colStart = 0;
  while (true) {
    const res = await smartFetch(
      `${ZOTERO_API_BASE}/users/${userId}/collections?limit=100&start=${colStart}`,
      {
        headers: zoteroHeaders(apiKey),
        useProxy: true,
      },
    );
    if (!res.ok) throw new Error(`同步目录失败（HTTP ${res.status}）`);
    const batch = (await res.json()) as Array<{
      key: string;
      version: number;
      data: { name?: string; parentCollection?: string | false };
    }>;
    for (const c of batch) {
      collections.push({
        key: c.key,
        version: c.version,
        name: c.data.name || '未命名目录',
        parentCollection: c.data.parentCollection,
      });
    }
    const total = Number(res.headers.get('Total-Results') || 0);
    colStart += batch.length;
    if (batch.length === 0 || colStart >= total) break;
  }
  await putCollections(collections);

  // 2. Sync items (incremental using `since`)
  const since = forceFull ? 0 : settings.zotero.lastLibraryVersion || 0;
  let start = 0;
  let latestVersion = since;
  const fetchedRaw: ZoteroRawItem[] = [];

  while (true) {
    onProgress?.(`正在同步 Zotero 条目（已获取 ${fetchedRaw.length} 条）...`);
    const query = new URLSearchParams({
      limit: '100',
      start: String(start),
    });
    if (since > 0) {
      query.set('since', String(since));
    }

    const res = await smartFetch(
      `${ZOTERO_API_BASE}/users/${userId}/items?${query.toString()}`,
      {
        headers: zoteroHeaders(apiKey),
        useProxy: true,
      },
    );
    if (!res.ok) throw new Error(`同步文献条目失败（HTTP ${res.status}）`);

    const headerVer = Number(res.headers.get('Last-Modified-Version') || 0);
    if (headerVer > latestVersion) latestVersion = headerVer;

    const batch = (await res.json()) as ZoteroRawItem[];
    fetchedRaw.push(...batch);
    const total = Number(res.headers.get('Total-Results') || 0);
    start += batch.length;
    if (batch.length === 0 || start >= total) break;
  }

  // Merge items, annotations, and notes
  const existingItems = await getAllItems();
  const itemMap = new Map<string, ZoteroItem>();
  for (const it of existingItems) {
    itemMap.set(it.key, it);
  }

  const existingAnns = await getAllAnnotations();
  const annByZoteroKey = new Map<string, PaperAnnotation>();
  for (const a of existingAnns) {
    if (a.zoteroKey) annByZoteroKey.set(a.zoteroKey, a);
  }

  for (const raw of fetchedRaw) {
    const d = raw.data;
    const itemType = String(d.itemType || 'document');

    if (itemType === 'annotation') {
      const parentAttachment = String(d.parentItem || '');
      if (!parentAttachment) continue;

      const existing = annByZoteroKey.get(raw.key);
      // Do not overwrite unsynced local modifications
      if (existing && existing.syncStatus !== 'synced') continue;

      let pos: AnnotationPosition = { pageIndex: 0 };
      try {
        if (typeof d.annotationPosition === 'string' && d.annotationPosition) {
          pos = JSON.parse(d.annotationPosition) as AnnotationPosition;
        }
      } catch {
        pos = { pageIndex: 0 };
      }

      const annType = String(d.annotationType || 'highlight');
      const normalizedType: PaperAnnotation['type'] =
        annType === 'ink' ||
        annType === 'underline' ||
        annType === 'note' ||
        annType === 'text' ||
        annType === 'image'
          ? annType
          : 'highlight';

      await putAnnotation({
        id: existing?.id || `zot_${raw.key}`,
        zoteroKey: raw.key,
        zoteroVersion: raw.version,
        attachmentKey: parentAttachment,
        type: normalizedType,
        color: String(d.annotationColor || '#ffd400'),
        text: typeof d.annotationText === 'string' ? d.annotationText : undefined,
        comment: typeof d.annotationComment === 'string' ? d.annotationComment : undefined,
        pageIndex: pos.pageIndex ?? 0,
        pageLabel: String(d.annotationPageLabel || (pos.pageIndex ?? 0) + 1),
        position: pos,
        syncStatus: 'synced',
        updatedAt: Date.now(),
      });
      continue;
    }

    if (itemType === 'note') {
      const parentItem = String(d.parentItem || '');
      if (parentItem) {
        const existingNotes = await getNotesByParent(parentItem);
        const matched = existingNotes.find((n) => n.zoteroKey === raw.key);
        if (!matched || matched.syncStatus === 'synced') {
          const html = String(d.note || '');
          const md = htmlToMarkdown(html);
          const firstLine = md.split('\n').find((l) => l.trim()) || 'Zotero 笔记';
          const noteTags = Array.isArray(d.tags)
            ? (d.tags as Array<{ tag?: string }>).map((t) => t.tag || '')
            : [];
          const isAiNote = noteTags.includes('ZotInk-AI');
          await putNote({
            id: matched?.id || `note_${raw.key}`,
            zoteroKey: raw.key,
            zoteroVersion: raw.version,
            parentItemKey: parentItem,
            title: firstLine.replace(/^#+\s*/, '').slice(0, 60),
            markdown: md,
            html,
            authorType: matched?.authorType || (isAiNote ? 'ai' : 'user'),
            syncStatus: 'synced',
            updatedAt: Date.now(),
          });
        }
      }
      continue;
    }

    const tagsRaw = Array.isArray(d.tags) ? (d.tags as Array<{ tag?: string }>) : [];
    const creatorsRaw = Array.isArray(d.creators) ? (d.creators as ZoteroCreator[]) : [];
    const collectionsRaw = Array.isArray(d.collections) ? (d.collections as string[]) : [];
    const extraStr = typeof d.extra === 'string' ? d.extra : '';
    const titleTranslation =
      extractTitleTranslationFromExtra(extraStr) ||
      (typeof d.shortTitle === 'string' && /[\u4e00-\u9fa5]/.test(d.shortTitle)
        ? d.shortTitle
        : undefined);

    itemMap.set(raw.key, {
      key: raw.key,
      version: raw.version,
      itemType,
      parentItem: typeof d.parentItem === 'string' ? d.parentItem : undefined,
      title: String(d.title || d.filename || '无标题条目'),
      titleTranslation,
      creators: creatorsRaw,
      date: String(d.date || ''),
      publicationTitle: String(d.publicationTitle || d.proceedingsTitle || d.bookTitle || ''),
      journalAbbreviation:
        typeof d.journalAbbreviation === 'string' ? d.journalAbbreviation : undefined,
      volume: typeof d.volume === 'string' ? d.volume : undefined,
      issue: typeof d.issue === 'string' ? d.issue : undefined,
      pages: typeof d.pages === 'string' ? d.pages : undefined,
      doi: typeof d.DOI === 'string' ? d.DOI : undefined,
      url: typeof d.url === 'string' ? d.url : undefined,
      issn: typeof d.ISSN === 'string' ? d.ISSN : undefined,
      language: typeof d.language === 'string' ? d.language : undefined,
      callNumber: typeof d.callNumber === 'string' ? d.callNumber : undefined,
      extra: extraStr || undefined,
      abstractNote: String(d.abstractNote || ''),
      tags: tagsRaw.map((t) => t.tag || '').filter(Boolean),
      collections: collectionsRaw,
      filename: typeof d.filename === 'string' ? d.filename : undefined,
      contentType: typeof d.contentType === 'string' ? d.contentType : undefined,
      linkMode: typeof d.linkMode === 'string' ? d.linkMode : undefined,
      dateModified: typeof d.dateModified === 'string' ? d.dateModified : undefined,
      rawData: d,
    });
  }

  // Link PDF attachments back onto parent items for fast library rendering
  const allItemsList = Array.from(itemMap.values());
  for (const it of allItemsList) {
    if (
      it.itemType === 'attachment' &&
      it.parentItem &&
      (it.contentType === 'application/pdf' || it.filename?.toLowerCase().endsWith('.pdf'))
    ) {
      const parent = itemMap.get(it.parentItem);
      if (parent && !parent.pdfAttachmentKey) {
        parent.pdfAttachmentKey = it.key;
      }
    }
  }

  await putItems(Array.from(itemMap.values()));

  settings.zotero.lastLibraryVersion = latestVersion;
  settings.zotero.lastSyncedAt = Date.now();
  await saveSettings(settings);

  onProgress?.('同步完成');
  return { itemCount: fetchedRaw.length, newVersion: latestVersion };
}

/**
 * Downloads PDF directly from Zotero Cloud Storage (fallback when WebDAV is not enabled).
 */
export async function downloadPdfFromZoteroStorage(
  settings: AppSettings,
  attachmentKey: string,
): Promise<ArrayBuffer> {
  const { apiKey, userId } = settings.zotero;
  if (!apiKey || !userId) {
    throw new Error('请先配置 Zotero 账号');
  }
  const res = await smartFetch(
    `${ZOTERO_API_BASE}/users/${userId}/items/${attachmentKey}/file`,
    {
      method: 'GET',
      headers: zoteroHeaders(apiKey),
      useProxy: true,
    },
  );
  if (!res.ok) {
    throw new Error(`从 Zotero 云存储下载 PDF 失败（HTTP ${res.status}），若使用 WebDAV 请在设置中开启 WebDAV`);
  }
  return res.arrayBuffer();
}

/**
 * Pushes local pending annotations (highlights, underlines, stylus ink, notes)
 * back to Zotero as native `itemType: "annotation"` child items.
 */
export async function pushPendingAnnotations(
  settings: AppSettings,
  attachmentKey?: string,
): Promise<{ created: number; updated: number; deleted: number; errors: string[] }> {
  const { apiKey, userId } = settings.zotero;
  if (!apiKey || !userId) {
    throw new Error('请先配置 Zotero API Key 并同步一次');
  }

  const all = await getAllAnnotations();
  const pending = all.filter(
    (a) =>
      a.syncStatus !== 'synced' &&
      (!attachmentKey || a.attachmentKey === attachmentKey) &&
      !a.attachmentKey.startsWith('local_'),
  );

  let created = 0;
  let updated = 0;
  let deleted = 0;
  const errors: string[] = [];

  for (const ann of pending) {
    try {
      if (ann.syncStatus === 'pending_delete') {
        if (ann.zoteroKey) {
          const delRes = await smartFetch(
            `${ZOTERO_API_BASE}/users/${userId}/items/${ann.zoteroKey}`,
            {
              method: 'DELETE',
              headers: zoteroHeaders(apiKey, {
                'If-Unmodified-Since-Version': String(ann.zoteroVersion ?? 0),
              }),
              useProxy: true,
            },
          );
          if (!delRes.ok && delRes.status !== 404) {
            throw new Error(`删除批注 ${ann.zoteroKey} 失败（HTTP ${delRes.status}）`);
          }
        }
        await deleteAnnotationLocal(ann.id);
        deleted++;
        continue;
      }

      // Build strict Zotero Web API v3 compliant annotation payload.
      // CRITICAL: Zotero API v3 ONLY permits `annotationText` on 'highlight' and 'underline'!
      const cleanPosition: Record<string, unknown> = {
        pageIndex: ann.position.pageIndex,
      };
      if (ann.type === 'ink') {
        cleanPosition.paths = ann.position.paths || [];
        cleanPosition.width = ann.position.width || 2;
      } else {
        cleanPosition.rects = ann.position.rects || [];
        if (ann.type === 'text' && ann.position.fontSize) {
          cleanPosition.fontSize = ann.position.fontSize;
        }
      }

      const payload: Record<string, unknown> = {
        itemType: 'annotation',
        parentItem: ann.attachmentKey,
        annotationType: ann.type,
        annotationComment:
          ann.type === 'text' ? ann.text || ann.comment || '' : ann.comment || '',
        annotationColor: ann.color,
        annotationPageLabel: ann.pageLabel || String(ann.pageIndex + 1),
        annotationSortIndex: buildSortIndex(ann.pageIndex, ann.position),
        annotationPosition: JSON.stringify(cleanPosition),
        tags: [],
      };

      if (ann.type === 'highlight' || ann.type === 'underline') {
        payload.annotationText = ann.text || '';
      }

      if (ann.syncStatus === 'pending_create' || !ann.zoteroKey) {
        const res = await smartFetch(`${ZOTERO_API_BASE}/users/${userId}/items`, {
          method: 'POST',
          headers: zoteroHeaders(apiKey, { 'Content-Type': 'application/json' }),
          body: JSON.stringify([payload]),
          useProxy: true,
        });
        if (!res.ok) {
          throw new Error(`上传批注失败（HTTP ${res.status}）`);
        }
        const json = (await res.json()) as {
          successful?: Record<string, { key: string; version: number }>;
          failed?: Record<string, { message?: string }>;
        };
        const okItem = json.successful?.['0'];
        if (!okItem) {
          throw new Error(json.failed?.['0']?.message || 'Zotero 拒绝了批注写入，请检查 API Key 是否勾选写权限');
        }
        await putAnnotation({
          ...ann,
          zoteroKey: okItem.key,
          zoteroVersion: okItem.version,
          syncStatus: 'synced',
          updatedAt: Date.now(),
        });
        created++;
      } else {
        const res = await smartFetch(
          `${ZOTERO_API_BASE}/users/${userId}/items/${ann.zoteroKey}`,
          {
            method: 'PATCH',
            headers: zoteroHeaders(apiKey, {
              'Content-Type': 'application/json',
              'If-Unmodified-Since-Version': String(ann.zoteroVersion ?? 0),
            }),
            body: JSON.stringify(payload),
            useProxy: true,
          },
        );
        if (!res.ok) {
          throw new Error(`更新批注失败（HTTP ${res.status}）`);
        }
        const newVer = Number(res.headers.get('Last-Modified-Version') || (ann.zoteroVersion || 0) + 1);
        await putAnnotation({
          ...ann,
          zoteroVersion: newVer,
          syncStatus: 'synced',
          updatedAt: Date.now(),
        });
        updated++;
      }
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err));
    }
  }

  return { created, updated, deleted, errors };
}

/**
 * Saves a Markdown note back to Zotero as a native Child Note (`itemType: "note"`).
 */
export async function syncNoteToZotero(settings: AppSettings, note: PaperNote): Promise<PaperNote> {
  const { apiKey, userId } = settings.zotero;
  if (!apiKey || !userId) {
    throw new Error('请先配置 Zotero 账号');
  }
  if (note.parentItemKey.startsWith('local_')) {
    throw new Error('当前为本地导入的 PDF，无法直接回传到 Zotero（仅 Zotero 同步文献支持）');
  }

  const html = markdownToZoteroHtml(note.markdown);

  if (!note.zoteroKey) {
    const res = await smartFetch(`${ZOTERO_API_BASE}/users/${userId}/items`, {
      method: 'POST',
      headers: zoteroHeaders(apiKey, { 'Content-Type': 'application/json' }),
      body: JSON.stringify([
        {
          itemType: 'note',
          parentItem: note.parentItemKey,
          note: html,
          tags: note.authorType === 'ai' ? [{ tag: 'ZotInk' }, { tag: 'ZotInk-AI' }] : [{ tag: 'ZotInk' }],
        },
      ]),
      useProxy: true,
    });
    if (!res.ok) {
      throw new Error(`创建 Zotero 笔记失败（HTTP ${res.status}）`);
    }
    const json = (await res.json()) as {
      successful?: Record<string, { key: string; version: number }>;
      failed?: Record<string, { message?: string }>;
    };
    const okItem = json.successful?.['0'];
    if (!okItem) {
      throw new Error(json.failed?.['0']?.message || '创建 Zotero 笔记失败，请确认 API Key 有写入权限');
    }
    const saved: PaperNote = {
      ...note,
      zoteroKey: okItem.key,
      zoteroVersion: okItem.version,
      html,
      syncStatus: 'synced',
      updatedAt: Date.now(),
    };
    await putNote(saved);
    return saved;
  } else {
    const res = await smartFetch(
      `${ZOTERO_API_BASE}/users/${userId}/items/${note.zoteroKey}`,
      {
        method: 'PATCH',
        headers: zoteroHeaders(apiKey, {
          'Content-Type': 'application/json',
          'If-Unmodified-Since-Version': String(note.zoteroVersion ?? 0),
        }),
        body: JSON.stringify({ note: html }),
        useProxy: true,
      },
    );
    if (!res.ok) {
      throw new Error(`更新 Zotero 笔记失败（HTTP ${res.status}）`);
    }
    const newVer = Number(res.headers.get('Last-Modified-Version') || (note.zoteroVersion || 0) + 1);
    const saved: PaperNote = {
      ...note,
      zoteroVersion: newVer,
      html,
      syncStatus: 'synced',
      updatedAt: Date.now(),
    };
    await putNote(saved);
    return saved;
  }
}

/**
 * Uploads a Markdown note as a real `.md` file attachment under the Zotero item,
 * creating the Zotero attachment metadata and uploading the zipped file to WebDAV.
 */
export async function uploadMarkdownNoteAsAttachment(
  settings: AppSettings,
  parentItemKey: string,
  title: string,
  markdown: string,
): Promise<{ attachmentKey: string; filename: string }> {
  const { apiKey, userId } = settings.zotero;
  if (!apiKey || !userId) {
    throw new Error('请先配置 Zotero API Key');
  }
  if (!settings.webdav.enabled || !settings.webdav.url) {
    throw new Error('上传 .md 文件附件需要先在设置中开启并配置 WebDAV（否则请使用“同步为 Zotero 子笔记”）');
  }
  if (parentItemKey.startsWith('local_')) {
    throw new Error('本地导入的 PDF 没有对应的 Zotero 条目');
  }

  const safeTitle = (title || '阅读笔记').replace(/[\\/:*?"<>|]/g, '_').slice(0, 60);
  const filename = `${safeTitle}.md`;
  const bytes = new TextEncoder().encode(markdown);

  // 1. Create Zotero attachment item
  const createRes = await smartFetch(`${ZOTERO_API_BASE}/users/${userId}/items`, {
    method: 'POST',
    headers: zoteroHeaders(apiKey, { 'Content-Type': 'application/json' }),
    body: JSON.stringify([
      {
        itemType: 'attachment',
        parentItem: parentItemKey,
        linkMode: 'imported_file',
        title: filename,
        contentType: 'text/markdown',
        filename,
        tags: [{ tag: 'ZotInk-Note' }],
      },
    ]),
    useProxy: true,
  });

  if (!createRes.ok) {
    throw new Error(`创建 Zotero 附件条目失败（HTTP ${createRes.status}）`);
  }
  const json = (await createRes.json()) as {
    successful?: Record<string, { key: string; version: number }>;
    failed?: Record<string, { message?: string }>;
  };
  const okItem = json.successful?.['0'];
  if (!okItem) {
    throw new Error(json.failed?.['0']?.message || 'Zotero 创建附件条目失败');
  }

  // 2. Upload zipped file + .prop to WebDAV
  await uploadAttachmentToWebDav(settings.webdav, okItem.key, filename, bytes);

  return { attachmentKey: okItem.key, filename };
}

/**
 * Backfills newly added metadata fields (titleTranslation, doi, extra, volume, etc.)
 * from `rawData` for items already cached in IndexedDB from earlier syncs.
 */
export function enrichItemFromRawData(item: ZoteroItem): ZoteroItem {
  const d = item.rawData;
  if (!d) return item;
  const extraStr = item.extra ?? (typeof d.extra === 'string' ? d.extra : '');
  const titleTranslation =
    item.titleTranslation ||
    extractTitleTranslationFromExtra(extraStr) ||
    (typeof d.shortTitle === 'string' && /[\u4e00-\u9fa5]/.test(d.shortTitle)
      ? d.shortTitle
      : undefined);

  return {
    ...item,
    titleTranslation,
    extra: extraStr || undefined,
    doi: item.doi || (typeof d.DOI === 'string' ? d.DOI : undefined),
    url: item.url || (typeof d.url === 'string' ? d.url : undefined),
    volume: item.volume || (typeof d.volume === 'string' ? d.volume : undefined),
    issue: item.issue || (typeof d.issue === 'string' ? d.issue : undefined),
    pages: item.pages || (typeof d.pages === 'string' ? d.pages : undefined),
    issn: item.issn || (typeof d.ISSN === 'string' ? d.ISSN : undefined),
    language: item.language || (typeof d.language === 'string' ? d.language : undefined),
    callNumber: item.callNumber || (typeof d.callNumber === 'string' ? d.callNumber : undefined),
    journalAbbreviation:
      item.journalAbbreviation ||
      (typeof d.journalAbbreviation === 'string' ? d.journalAbbreviation : undefined),
  };
}

/**
 * Writes `titleTranslation: ...` into the Zotero item's `extra` field,
 * matching the exact convention of `zotero-pdf-translate` on desktop.
 */
export async function updateItemTitleTranslationInZotero(
  settings: AppSettings,
  item: ZoteroItem,
  translatedTitle: string,
): Promise<ZoteroItem> {
  const updatedExtra = upsertTitleTranslationInExtra(item.extra || '', translatedTitle);
  const localUpdated: ZoteroItem = {
    ...item,
    titleTranslation: translatedTitle.trim(),
    extra: updatedExtra,
  };

  if (item.isLocalOnly || !settings.zotero.apiKey || !settings.zotero.userId) {
    await putItems([localUpdated]);
    return localUpdated;
  }

  const res = await smartFetch(
    `${ZOTERO_API_BASE}/users/${settings.zotero.userId}/items/${item.key}`,
    {
      method: 'PATCH',
      headers: zoteroHeaders(settings.zotero.apiKey, {
        'Content-Type': 'application/json',
        'If-Unmodified-Since-Version': String(item.version ?? 0),
      }),
      body: JSON.stringify({ extra: updatedExtra }),
      useProxy: true,
    },
  );

  if (!res.ok) {
    // Still save locally so user sees the translation, then report error
    await putItems([localUpdated]);
    throw new Error(`标题翻译已保存到本机，但回传 Zotero 失败（HTTP ${res.status}）`);
  }

  const newVer = Number(res.headers.get('Last-Modified-Version') || (item.version || 0) + 1);
  const synced: ZoteroItem = {
    ...localUpdated,
    version: newVer,
  };
  await putItems([synced]);
  return synced;
}

/**
 * Downloads a text/markdown attachment directly from Zotero Storage (fallback when WebDAV is off).
 */
export async function downloadTextAttachmentFromZoteroStorage(
  settings: AppSettings,
  attachmentKey: string,
): Promise<string> {
  const { apiKey, userId } = settings.zotero;
  if (!apiKey || !userId) throw new Error('请先配置 Zotero 账号');
  const res = await smartFetch(
    `${ZOTERO_API_BASE}/users/${userId}/items/${attachmentKey}/file`,
    {
      method: 'GET',
      headers: zoteroHeaders(apiKey),
      useProxy: true,
    },
  );
  if (!res.ok) {
    throw new Error(`下载文本附件失败（HTTP ${res.status}）`);
  }
  return res.text();
}

/**
 * Optionally saves reading progress into Zotero's `extra` field (`readingProgress: 65% (9/14)`).
 */
export async function syncReadingProgressToZoteroExtra(
  settings: AppSettings,
  item: ZoteroItem,
  progress: ReadingProgress,
): Promise<ZoteroItem | null> {
  if (
    !settings.zotero.syncReadingProgressToExtra ||
    item.isLocalOnly ||
    !settings.zotero.apiKey ||
    !settings.zotero.userId
  ) {
    return null;
  }

  const tagLine = `readingProgress: ${progress.percent}% (${progress.currentPage}/${progress.totalPages})`;
  const lines = (item.extra || '').split(/\r?\n/).filter((l) => l.length > 0);
  let replaced = false;
  const nextLines = lines.map((l) => {
    if (/^\s*readingProgress\s*[:=]/i.test(l)) {
      replaced = true;
      return tagLine;
    }
    return l;
  });
  if (!replaced) nextLines.push(tagLine);
  const updatedExtra = nextLines.join('\n');

  const res = await smartFetch(
    `${ZOTERO_API_BASE}/users/${settings.zotero.userId}/items/${item.key}`,
    {
      method: 'PATCH',
      headers: zoteroHeaders(settings.zotero.apiKey, {
        'Content-Type': 'application/json',
        'If-Unmodified-Since-Version': String(item.version ?? 0),
      }),
      body: JSON.stringify({ extra: updatedExtra }),
      useProxy: true,
    },
  );
  if (!res.ok) return null;

  const newVer = Number(res.headers.get('Last-Modified-Version') || (item.version || 0) + 1);
  const updated: ZoteroItem = {
    ...item,
    version: newVer,
    extra: updatedExtra,
  };
  await putItems([updated]);
  return updated;
}


