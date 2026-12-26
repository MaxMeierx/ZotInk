// Run npm run test:sync. Set CHROMIUM_PATH if Chromium is not in /usr/bin.
// A fresh Chromium profile and mocked HTTP keep these tests isolated from real libraries.
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright-core');
const bundle = require('esbuild').buildSync({
  stdin: {
    contents: `
      import * as db from './src/services/db';
      import * as z from './src/services/zotero';
      import * as dav from './src/services/webdav';
      Object.assign(window, {db, z, dav});
    `,
    resolveDir: process.cwd(),
  },
  format: 'iife', bundle: true, write: false,
}).outputFiles[0].text;

const browser = await chromium.launch({
  headless: true, executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium',
});
try {
  const page = await browser.newPage();
  page.on('console', message => console.log(message.text()));
  await page.route('**/*', route => route.fulfill({ body: '<!doctype html>', contentType: 'text/html' }));
  await page.goto('http://localhost/');
  await page.addScriptTag({ content: bundle });
  await page.evaluate(async () => {
    function check(ok, name) {
      if (!ok) throw new Error(name);
      console.log('PASS', name);
    }
    async function fails(promise, message) {
      try { await promise; } catch (e) {
        if (message.test(e.message)) return;
        throw e;
      }
      throw new Error('Expected failure ' + message);
    }
    await new Promise((resolve, reject) => {
      const request = indexedDB.open('zotink-reader-db', 5);
      request.onupgradeneeded = () => {
        const notes = request.result.createObjectStore('notes', { keyPath: 'id' });
        notes.createIndex('by-parent', 'parentItemKey');
        notes.put({ id: 'old', parentItemKey: 'P', markdown: 'before upgrade' });
      };
      request.onsuccess = () => { request.result.close(); resolve(); };
      request.onerror = () => reject(request.error);
    });
    const old = await db.getNotesByParent('P');
    check(old[0]?.markdown === 'before upgrade' && !(await db.hasRestoreSnapshot()), '旧库升级保留笔记及索引');
    await db.deleteNoteLocal('old');
    const s = await db.loadSettings();
    Object.assign(s.zotero, { apiKey: 'mock-key', userId: '1', lastLibraryVersion: 5 });
    Object.assign(s.webdav, { enabled: true, url: 'https://dav.invalid', password: 'mock-password' });
    s.ai.providers[0].apiKey = 'mock-provider';
    await db.saveSettings(s);
    const note = {
      id: 'local1', zoteroKey: 'PART1', zoteroVersion: 5, parentItemKey: 'P', splitGroupId: 'group',
      continuationKeys: [{ key: 'PART2', version: 5 }], markdown: 'ONE + TWO', syncStatus: 'synced',
      title: 'ONE', updatedAt: 1,
    };
    const paper = { key: 'P', itemType: 'journalArticle', version: 2, title: 'x', tags: [], collections: [] };
    await db.putItems([paper]);
    await db.putNote(note);
    const local = async () => (await db.getAllNotes())[0];
    const backup = JSON.parse(JSON.stringify(await db.exportLocalBackup()));
    check(!JSON.stringify(backup).includes('mock-'), '备份默认移除凭据');
    await fails(db.importLocalBackup({ schemaVersion: 1 }, 'overwrite'), /备份/);
    await fails(db.importLocalBackup({ ...backup, notes: [note, note] }, 'overwrite'), /重复/);
    check((await local()).markdown === note.markdown, '无效备份不清空数据');
    const legacy = structuredClone(backup);
    delete legacy.settings.translator.resultFontSize;
    delete legacy.settings.reader.penConfig;
    delete legacy.settings.reader.uiAccent;
    delete legacy.settings.ai.reasoningEffort;
    await db.importLocalBackup(legacy);
    const normalized = await db.loadSettings();
    check(normalized.reader.penConfig.opacity === s.reader.penConfig.opacity &&
      normalized.translator.resultFontSize === s.translator.resultFontSize &&
      normalized.ai.reasoningEffort === s.ai.reasoningEffort, '缺少新版设置项时补齐默认值');
    legacy.settings.translator.resultFontSize = 'invalid';
    await fails(db.importLocalBackup(legacy, 'overwrite'), /备份/);
    await db.putCollections([{ key: 'OLD', version: 1, name: 'old' }]);
    await db.saveCachedTextAttachment('OLD', 'old.md', 'old text', 1);
    const empty = { ...backup, notes: [] };
    await fails(db.importLocalBackup({ ...empty, localItems: [{ ...paper, isLocalOnly: true }] }, 'overwrite'), /冲突/);
    check((await local()).markdown === note.markdown && !(await db.getRestoreSnapshot()) &&
      (await db.loadSettings()).zotero.apiKey === 'mock-key', '事务中途失败时数据、设置和快照一起回滚');
    await db.importLocalBackup(empty, 'overwrite');
    check(!(await local()), '有效覆盖恢复');
    check(!(await db.getAllItems()).length && !(await db.getAllCollections()).length &&
      !(await db.getCachedTextAttachment('OLD')), '覆盖恢复同时清理旧文献、分类和文本缓存');
    await db.importLocalBackup(await db.getRestoreSnapshot(), 'overwrite');
    await db.importLocalBackup(backup);
    const restored = await db.loadSettings();
    check((await local()).markdown === note.markdown && restored.zotero.apiKey === 'mock-key' &&
      restored.zotero.lastLibraryVersion === 0, '撤回覆盖和合并保留凭据并重置增量同步版本');
    await db.putNote({ ...note, markdown: 'pending', syncStatus: 'pending_update' });
    await db.importLocalBackup(backup);
    check((await local()).markdown === 'pending', '合并备份不覆盖待上传编辑');
    const other = structuredClone(backup);
    Object.assign(other.settings.zotero, { userId: '2', apiKey: 'other-key' });
    other.includesSecrets = true;
    await fails(db.importLocalBackup(other), /账号不一致/);
    check((await db.loadSettings()).zotero.userId === '1', '跨账号合并不改变当前账号');
    let replay = 0;
    window.fetch = async () => { replay++; throw new Error('unexpected request'); };
    const queued = { ...note, syncStatus: 'pending_delete', deleteUserId: '2' };
    other.notes = [queued];
    other.annotations = [{ id: 'aa', syncStatus: 'pending_delete', attachmentKey: 'PDF', type: 'highlight',
      zoteroKey: 'ANN', deleteUserId: '2', position: {pageIndex: 0}, pageIndex: 0, updatedAt: 1 }];
    await db.importLocalBackup(other, 'overwrite');
    const switched = await db.loadSettings();
    await z.pushPendingDeletedNotes(switched);
    await z.pushPendingAnnotations(switched);
    check(replay === 0 && (await local()).deleteConflict && (await db.getAllAnnotations())[0].syncStatus === 'synced',
      '备份里的历史删除不重放，笔记和批注恢复可见');
    await db.importLocalBackup(backup, 'overwrite');
    await db.saveSettings(s);
    for (const deleteUserId of ['2', undefined]) {
      await db.putNote({ ...queued, deleteUserId, attachmentKey: 'MD', deleteLinkedAttachment: true });
      await z.pushPendingDeletedNotes(s);
      check(!replay && (await local()).deleteConflict, '隔离异账号或来源不明的删除任务 ' + deleteUserId);
    }
    await db.putNote(note);

    const json = (body, version = 6, total = body.length ?? 0) => Response.json(body, {
      headers: { 'Last-Modified-Version': String(version), 'Total-Results': String(total) },
    });
    const status = code => new Response(null, { status: code });
    const target = url => new URL(new URL(url, location.href).searchParams.get('target'));
    const part = i => ({ key: 'PART' + i, version: 6, data: {
      itemType: 'note', note: i === 1 ? '<p>ONE</p>' : '<p>TWO changed</p>', parentItem: 'P',
      tags: [{ tag: 'ZotInk-Split:group:' + i + '/2' }],
    } });
    let children = () => status(503);
    let deleted = () => json({ items: [], collections: [] });
    let items = () => json([part(2), {key:'P', version:6, data:paper},
      {key:'ANN', version:6, data:{itemType:'annotation', parentItem:'PDF'}},
      {key:'OTHER', version:6, data:{itemType:'note', parentItem:'P', note:'<p>independent</p>'}}]);
    let collections = () => json([{key:'C', version:6, data:{name:'New'}}]);
    const library = async url => {
      const u = target(url);
      if (u.pathname.endsWith('/collections')) return collections();
      if (u.pathname.endsWith('/items')) return items();
      if (u.pathname.endsWith('/deleted')) return deleted();
      if (u.pathname.endsWith('/children')) return children(u);
      throw new Error('unexpected URL ' + u);
    };
    window.fetch = library;
    await fails(z.syncZoteroLibrary(s), /分卷/);
    check(!(await db.getAllCollections()).length && !(await db.getAllAnnotations()).length &&
      (await db.getAllNotes()).length === 1 && !(await db.getAllItems()).length, '分页请求失败不留下部分写入');
    deleted = () => status(503);
    await fails(z.syncZoteroLibrary(s), /删除记录/);
    check((await db.loadSettings()).zotero.lastLibraryVersion === 5, '删除记录失败不推进版本');
    deleted = () => json({ items: [], collections: [] });
    children = () => json([part(2)]);
    const idb = await db.getDb();
    const getGroup = () => idb.get('notes', note.id);
    const partial = await z.syncZoteroLibrary(s);
    check((await getGroup()).markdown === note.markdown && (await getGroup()).zoteroKey === 'PART1' &&
      partial.warnings[0].includes('group') && partial.warnings[0].includes('P'), '缺卷保留原文和主键并提示受影响的文献');
    check(s.zotero.lastLibraryVersion === 6 && (await db.getAllItems()).length === 1 &&
      (await db.getAllNotes()).length === 2 && (await db.getAllAnnotations()).length === 1,
      '损坏的分卷不阻塞其他文献、笔记或批注');
    items = () => json([]);
    await db.saveSettings({ ...s, webdav: { ...s.webdav, password: 'changed' } });
    children = u => json([part(Number(u.searchParams.get('start')) + 1)], 6, 2);
    const repaired = await z.syncZoteroLibrary(s);
    check((await db.loadSettings()).webdav.password === 'changed', '同步只更新进度，保留新设置');
    check((await getGroup()).markdown.includes('ONE') && (await getGroup()).markdown.includes('TWO changed') &&
      !repaired.warnings.length && !s.zotero.pendingSplitGroups.length, '无新增条目时也能分页重试并合并修复的分卷');
    await db.deleteNoteLocal('note_OTHER');
    const prior = await db.loadSettings();
    const beforeFailure = await idb.get('collections','C');
    collections = () => json([{key:'C2',version:6,data:{name:'rollback'}}]);
    items = () => json([{key:'AA',version:6,data:{itemType:'annotation',parentItem:'PDF'}},
      {key:'NEW',version:6,data:{itemType:'note',parentItem:'P',note:'test'}},
      {version:6,data:{itemType:'journalArticle',title:'missing key'}}]);
    await fails(z.syncZoteroLibrary(s), /key|DataError/i);
    check(!!beforeFailure && !!await idb.get('collections','C') && !await idb.get('collections','C2') &&
      !await idb.get('annotations','zot_AA') && !await idb.get('notes','note_NEW') &&
      (await db.loadSettings()).zotero.lastSyncedAt === prior.zotero.lastSyncedAt, '事务末尾写入失败时分类、批注、笔记和游标全部回滚');

    items = async () => {
      await db.saveSettings(structuredClone(switched));
      return json([{key:'LATE',version:6,data:{itemType:'journalArticle'}}]);
    };
    await fails(z.syncZoteroLibrary(s), /配置或文库/);
    check((await db.loadSettings()).zotero.userId === '2' &&
      !await idb.get('items','LATE') && !await idb.get('collections','C2') && !(await db.getAllNotes()).length,
      '切换账号后旧同步响应不能写入新文库');
    await db.saveSettings(structuredClone(prior));
    check((await getGroup()).markdown.includes('TWO changed'), '切回原账号恢复之前的笔记');
    await db.saveSettings(s);
    collections = () => json([]);

    const single = { ...note, splitGroupId: undefined, continuationKeys: undefined };
    let deletes = 0;
    for (const version of [20, 5]) {
      await db.putNote({ ...single, syncStatus: 'pending_delete', deleteUserId: '1' });
      window.fetch = async (_, opts) => {
        if (opts.method === 'GET') return json({ key: 'PART1', version, data: { note: 'newer' } });
        deletes++;
        return status(412);
      };
      await z.pushPendingDeletedNotes(s);
      check(deletes === (version === 20 ? 0 : 1) && (await local()).deleteConflict &&
        (await local()).syncStatus === 'pending_update', '待删除冲突停止重试并恢复可见，远端版本 ' + version);
    }

    const deleteCalls = [];
    let confirms = 0;
    window.fetch = async (url, opts) => {
      const key = target(url).pathname.split('/').pop();
      deleteCalls.push(opts.method + ' ' + key);
      if (opts.method === 'GET') return json({key, version:7, data:{}});
      return status(412);
    };
    await fails(z.deleteNoteFromZotero(s, {...single, attachmentKey:'MD', attachmentVersion:5},
      {deleteLinkedAttachment:true, confirmChanged: () => { confirms++; return true; }}), /停止/);
    check(confirms === 1 && deleteCalls.join() === 'GET PART1,GET MD,DELETE PART1',
      '合并确认冲突且笔记删除遇到 412 时不删除关联文件');
    let davDeletes = 0;
    window.fetch = async (_, opts) => { if (opts.method === 'DELETE') davDeletes++; return status(404); };
    await z.deleteMarkdownAttachmentInZotero(s, 'GONE', 5);
    check(!davDeletes, 'Zotero 未找到附件时不删除同名 WebDAV 文件');
    await db.putNote({...single, syncStatus:'pending_delete',deleteUserId:'1'});
    check(await z.pushPendingDeletedNotes(s) === 1 && !(await local()), '正常处理同账号的离线删除队列');

    let writes = 0;
    window.fetch = async (url, opts) => {
      const u = target(url);
      if (opts.method !== 'GET') { writes++; return status(204); }
      if (u.pathname.endsWith('/children')) return json([part(1), part(2)]);
      return json(u.pathname.endsWith('PART1') ? { ...part(1), version: 6 } : part(2));
    };
    await db.putNote({ ...note, zoteroVersion: 6, syncStatus: 'pending_update' });
    const conflict = await z.syncNoteToZotero(s, await local()).catch(error => error.conflict);
    check(writes === 0 && conflict?.remoteMarkdown.includes('TWO changed') &&
      conflict.remoteContinuations[0].version === 6, '续卷版本冲突在写入前停止并展示完整远端内容');

    const edits = [];
    window.fetch = async (_, opts) => {
      if (opts.method === 'GET') return json({ ...paper, version: 12, data: {
        extra: 'DOI: new value', tags: [{ tag: 'remote', type: 1 }], collections: ['C'],
      } });
      edits.push(JSON.parse(opts.body));
      return status(edits.length === 1 ? 412 : 204);
    };
    await z.updateItemMetadataInZotero(s, { ...paper, extra: 'DOI: old value' },
      { readingStatus: 'read', tags: ['local'], collections: ['D'] });
    check(edits[1].extra.includes('DOI: new value') && edits[1].tags[0].type === 1 &&
      edits[1].tags[1].tag === 'local' && edits[1].collections.join() === 'C,D', '冲突后保留远端 Extra、标签和分类');

    edits.length = 0;
    const translated = await z.updateItemTitleTranslationInZotero(s, paper, '译文');
    check(edits[1].extra.includes('DOI: new value') && translated.tags[0] === 'remote' &&
      translated.collections[0] === 'C', '翻译标题遇到冲突保留最新远端字段');
    edits.length = 0;
    const progress = await z.syncReadingProgressToZoteroExtra(s, paper, { percent: 25, currentPage: 5, totalPages: 20 });
    check(edits[1].extra.includes('DOI: new value') && progress.tags[0] === 'remote' &&
      progress.collections[0] === 'C', '进度遇到冲突保留最新远端字段');

    await db.putNote({ ...single, syncStatus: 'pending_update' });
    let finish, signal, body;
    const reached = new Promise(resolve => { signal = resolve; });
    window.fetch = async (_, opts) => new Promise(resolve => {
      body = JSON.parse(opts.body);
      finish = () => resolve(status(204));
      signal();
    });
    const save = z.syncNoteToZotero(s, single);
    await reached;
    await db.putNote({ ...single, markdown: 'new edit', syncStatus: 'pending_update' });
    finish();
    await save;
    const saved = await local();
    check(saved.markdown === 'new edit' && saved.syncStatus === 'pending_update' &&
      saved.zoteroVersion === 6, '上传回执保留并发编辑和新版本');
    check(!('tags' in body), '普通笔记更新不覆盖自定义标签');
    const record = await z.reconcileReadingProgressFromZotero([
      { ...paper, extra: 'Read_Status: To Read' },
      { key: 'PDF', itemType: 'attachment', parentItem: 'P', contentType: 'application/pdf' },
    ], [{ attachmentKey: 'PDF', pageIndex: 5, syncStatus: 'synced' }]);
    check(record[0]?.status === 'unread' && !record[0].currentPage, '明确未读优先于批注推断');

    const manual = {...record[0], source:'manual_status', updatedAt:1000, status:'unread'};
    await db.saveReadingProgress(manual);
    const pdf = {key:'PDF', itemType:'attachment', parentItem:'P', contentType:'application/pdf'};
    const tagOnly = {...paper, tags:['在读'], dateModified:new Date(5000).toISOString()};
    const kept = await z.reconcileReadingProgressFromZotero([tagOnly, pdf], []);
    check(kept[0].status === 'unread', '普通条目修改时间不会覆盖手动阅读状态');
    const dated = await z.reconcileReadingProgressFromZotero([{...tagOnly,
      extra:'Read_Status: Read\nRead_Status_Date: 2026-01-01T00:00:00Z'}, pdf], []);
    check(dated[0].status === 'read', '有明确新时间的远端状态仍可同步');
    window.fetch = async () => status(503);
    await fails(z.syncReadingProgressToZoteroExtra(s, paper, manual), /HTTP 503/);
    check((await db.getReadingProgress('PDF')).status === 'read', '回传进度收到 HTTP 503 时报告失败并保留本机记录');

    const meta = { key: 'MD', version: 3, itemType: 'attachment', filename: 'note.md', parentItem: 'P' };
    await db.putItems([meta]);
    await db.putNote({...saved, attachmentKey:'MD',attachmentVersion:3});
    await db.saveCachedTextAttachment('MD', 'note.md', 'cached version three', 3);
    window.fetch = library;
    items = () => json([{ key: 'MD', version: 8, data: { ...meta, version: 8 } }], 8);
    deleted = () => json({ items: [], collections: [] }, 8);
    await z.syncZoteroLibrary(s);
    check(!(await db.getCachedTextAttachment('MD')), '远端附件版本变化使文本缓存失效');

    const files = new Map();
    let puts = 0, patch = 412, failProp = false, concurrent = null;
    window.fetch = async (url, opts) => {
      const u = target(url);
      if (u.host === 'api.zotero.org') {
        if (opts.method === 'GET') return json({ key: 'MD', version: 8, data: meta });
        if (opts.method === 'PATCH') {
          if (concurrent) for (const [key, value] of concurrent) files.set(key, value);
          return status(patch);
        }
      }
      const key = u.pathname;
      const current = files.get(key);
      if (opts.method === 'GET') return current ?
        new Response(current.body, { headers: { ETag: current.tag } }) : status(404);
      if (opts.method !== 'PUT') throw new Error('unexpected ' + opts.method);
      if (current ? opts.headers['If-Match'] !== current.tag : opts.headers['If-None-Match'] !== '*') return status(412);
      if (failProp && key.endsWith('.prop')) return status(503);
      files.set(key, { body: opts.body, tag: '"' + (++puts) + '"' });
      return status(204);
    };
    const update = (version, originalContent = 'old') =>
      z.updateMarkdownAttachmentInZotero(s, { ...meta, version, originalContent }, 'new', 'edited');
    await fails(update(3), /附件已变化/);
    check(!puts, '过期附件在写 WebDAV 前中止');
    await dav.uploadAttachmentToWebDav(s.webdav, 'MD', 'note.md', new TextEncoder().encode('old'));
    const linked = await local();
    const mismatch = await z.uploadMarkdownNoteAsAttachment(s, 'P', linked.title, linked.markdown,
      {key:'MD', version:linked.attachmentVersion, note:linked}).catch(error=>error.conflict);
    check(mismatch?.remoteVersion === 8 && mismatch.remoteMarkdown === 'old' && puts === 2,
      '附件过期时加载远端正文供对比，未确认前不写入');
    const oldProp = files.get('/zotero/MD.prop').body;
    const content = async () => (await dav.downloadTextAttachmentFromWebDav(s.webdav, 'MD')).content;
    await fails(update(8, 'stale'), /WebDAV 文件已变化/);
    check(puts === 2, '仅 WebDAV 内容变化也会中止覆盖');
    failProp = true;
    await fails(update(8), /503/);
    check(await content() === 'old', '属性文件上传失败恢复 ZIP');
    failProp = false;
    await fails(update(8), /412/);
    check(await content() === 'old' && files.get('/zotero/MD.prop').body === oldProp,
      '元数据冲突恢复 WebDAV 的 ZIP 和属性文件');
    patch = 204;
    await z.uploadMarkdownNoteAsAttachment(s, 'P', 'new', 'edited', {
      key:'MD', version:mismatch.remoteVersion, originalContent:mismatch.remoteMarkdown,note:linked,
    });
    check((await local()).attachmentVersion === 9 && (await local()).markdown === saved.markdown,
      '确认过的附件可以原地更新，保留本地笔记正文');
    check(await content() === 'edited' && (await db.getCachedTextAttachment('MD')).version === 9,
      '正常更新后缓存绑定新版本');

    concurrent = new Map(files);
    // Simulate a second writer replacing both files after our PUTs.
    patch = 412;
    await fails(z.updateMarkdownAttachmentInZotero(s, { ...meta, version: 8, originalContent: 'edited' },
      'newer', 'stale draft'), /未能完整回滚/);
    check(await content() === 'edited' && files.get('/zotero/MD.prop') === concurrent.get('/zotero/MD.prop'),
      '回滚不撤销其他设备刚写入的新版本');
    patch = 204;
    concurrent = null;
    await z.updateMarkdownAttachmentInZotero(s, {...meta,version:8,originalContent:'edited'}, 'viewer','viewer edited');
    check((await local()).attachmentFilename === 'viewer.md' && (await local()).attachmentNeedsReview &&
      (await local()).markdown === saved.markdown, '预览编辑器保存后刷新关联信息，不静默覆盖不同的笔记正文');

    let weakPuts = 0;
    const modified = 'Sat, 26 Dec 2026 00:00:00 GMT';
    let hasDate = false;
    window.fetch = async (url, opts) => {
      const file = files.get(target(url).pathname);
      if (opts.method === 'GET') return new Response(file.body, {
        headers: { ETag: 'W/' + file.tag, ...(hasDate ? {'Last-Modified':modified} : {}) },
      });
      if (opts.headers['If-Unmodified-Since'] !== modified) throw new Error('缺少条件请求头');
      weakPuts++;
      return status(204);
    };
    const weakUpdate = () => dav.uploadAttachmentToWebDav(s.webdav, 'MD', 'viewer.md',
      new TextEncoder().encode('compatible'), { originalContent:'viewer edited', commit:async()=>{} });
    await fails(weakUpdate(), /无法安全覆盖/);
    check(!weakPuts, '只有弱 ETag 且没有修改时间时拒绝无条件覆盖');
    hasDate = true;
    await weakUpdate();
    check(weakPuts === 2, '弱 ETag 搭配最后修改时间时使用条件写入');

    const calls = [];
    window.fetch = async (url, opts) => {
      calls.push([opts.method, target(url).pathname, opts.headers['If-Unmodified-Since-Version']]);
      if (opts.method === 'POST') return json({successful:{0:{key:'UNUSED',version:10}}});
      if (opts.method === 'PUT') return status(412);
      return status(204);
    };
    await fails(z.uploadMarkdownNoteAsAttachment(s, 'P','new','new'), /412/);
    check(calls.length === 3 && calls[2][0] === 'DELETE' && calls[2][1].endsWith('/items/UNUSED') &&
      calls[2][2] === '10', '新建上传失败只清理刚刚创建且版本未变的空附件');
  });
} finally {
  await browser.close();
}
