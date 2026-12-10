'use strict';

// The input catalogue is never rewritten. All output paths are fixed.
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { parse } = require('yaml');

const STATUSES = new Set(['active', 'archived', 'disabled', 'moved', 'not_found', 'unknown', 'deprecated']);
const GH_PATH = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/(?!\.{1,2}$)[A-Za-z0-9_.-]{1,100}$/;
const GF_ID = /^[1-9]\d{0,14}$/;
const ARCHIVE = new Set(['archived', 'disabled', 'discontinued', 'deprecated']);
const NEW = () => ({ version: 1, projects: {} });

function sourceKey({ from, link }) {
  const value = String(link);
  if (from === 'github' && GH_PATH.test(value)) return 'github:' + value.toLowerCase();
  if (from === 'greasyfork' && GF_ID.test(value)) return 'greasyfork:' + value;
  // New providers or invalid locators stay in the catalogue, without network requests.
  return 'unknown:' + createHash('sha256').update(JSON.stringify([from, link])).digest('hex');
}

function officialUrl(row) {
  const key = sourceKey(row);
  if (key.startsWith('github:')) return 'https://github.com/' + row.link;
  if (key.startsWith('greasyfork:')) return 'https://greasyfork.org/zh-CN/scripts/' + row.link;
  return null;
}

function readCatalog(root) {
  const rows = [];
  function visit(dir, prefix = '') {
    for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a,b) => cmp(a.name,b.name))) {
      const rel = prefix + e.name, full = path.join(dir, e.name);
      if (e.isSymbolicLink()) throw new Error('目录不能包含符号链接：' + rel);
      if (e.isDirectory()) { visit(full, rel + '/'); continue; }
      if (!/\.ya?ml$/i.test(rel) || !e.isFile()) continue;
      const docs = parse(fs.readFileSync(full, 'utf8'), { maxAliasCount: 0 });
      if (!Array.isArray(docs)) throw new Error('应为 YAML 项目列表：' + rel);
      docs.forEach((row, i) => {
        if (!row || typeof row !== 'object' || typeof row.name !== 'string' || !row.name.trim() ||
            typeof row.from !== 'string' || !['string','number'].includes(typeof row.link)) {
          throw new Error('无效项目：' + rel + '#' + (i+1));
        }
        rows.push({ category: rel.replace(/\.ya?ml$/i,''), from:row.from, link:row.link, name:row.name });
      });
    }
  }
  visit(path.join(root,'RAW_DATA'));
  if (!rows.length) throw new Error('清单为空；保留上一版结果。');
  return rows;
}

const cmp = (a,b) => a === b ? 0 : a < b ? -1 : 1;
const isArchived = r => !!r && (ARCHIVE.has(r.status) ||
  (['unknown','not_found'].includes(r.status) && ARCHIVE.has(r.lastConfirmedArchive)));
const isoDay = d => (d instanceof Date ? d : new Date(d)).toISOString().slice(0,10);
const safeDay = d => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d) && Number.isFinite(Date.parse(d)) && isoDay(d) === d;

// Only URLs of repository pages are rendered as links, not arbitrary redirects.
function canonicalLink(url, source) {
  if (typeof url !== 'string' || source !== 'github' || !url.startsWith('https://github.com/')) return undefined;
  const repo = url.slice('https://github.com/'.length);
  return GH_PATH.test(repo) ? url : undefined;
}

// An independently reviewed maintainer notice is not equivalent to the platform archive flag.
// Only pin notices under the exact repository and apply them after checking its numeric ID.
function validateOverrides(doc = NEW()) {
  if (!doc || doc.version !== 1 || !doc.projects || typeof doc.projects !== 'object' || Array.isArray(doc.projects))
    throw new Error('无效的人工复核文件。');
  for (const [key,o] of Object.entries(doc.projects)) {
    const repo = key.startsWith('github:') ? key.slice(7) : '';
    const gf = key.startsWith('greasyfork:') ? key.slice('greasyfork:'.length) : '';
    if (!(GH_PATH.test(repo) && repo === repo.toLowerCase() || GF_ID.test(gf)) || !o || o.status !== 'discontinued' ||
        !/^[1-9]\d{0,19}$/.test(String(o.projectId)) || !safeDay(o.reviewedOn)) throw new Error('无效的人工复核记录：'+key);
    validateEvidence(key, o.projectId, o.evidenceUrl);
  }
  return doc.projects;
}

function validateEvidence(key, projectId, evidenceUrl) {
  const [source,locator] = key.split(':');
  const repo = source === 'github' && GH_PATH.test(locator) && locator, gf = source === 'greasyfork' && GF_ID.test(locator) && locator;
  if ((!repo && !gf) || typeof evidenceUrl !== 'string' || !/^https:\/\/(?:github\.com|greasyfork\.org)\//i.test(evidenceUrl) ||
      /[\s<>()[\]\\|\x00-\x1f\x7f]/.test(evidenceUrl))
    throw new Error('无效的停维证据：'+key);
  const proof = new URL(evidenceUrl);
  if (gf) {
    const m = /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?scripts\/([1-9]\d*)(?:-[^/]+)?\/?$/i.exec(proof.pathname);
    if (proof.origin !== 'https://greasyfork.org' || proof.username || proof.password || proof.search ||
        proof.hash || !m || m[1] !== gf || String(projectId) !== gf || /%(?:2f|5c|0d|0a)/i.test(proof.pathname))
      throw new Error('复核证据不属于原脚本：'+key);
    return;
  }
  const [,owner,name,...parts] = proof.pathname.split('/');
  const suffix = parts.join('/');
  if (proof.origin !== 'https://github.com' || proof.username || proof.password || proof.search ||
      [owner,name].join('/').toLowerCase() !== repo ||
      !/^(?:blob\/[0-9a-f]{40}\/.+|issues\/\d+|discussions\/\d+|releases\/tag\/[^/]+)$/.test(suffix) ||
      proof.hash && !/^#[A-Za-z0-9_-]+$/.test(proof.hash) ||
      /%(?:2f|5c|0d|0a)/i.test(proof.pathname)) throw new Error('复核证据不属于原仓库：'+key);
}

function advance(obs, old, key, day, override) {
  const source = key.split(':',1)[0];
  if (!obs || !STATUSES.has(obs.status)) throw new Error('Unrecognized checker status');
  const r = {status:obs.status};
  if (obs.source && obs.source !== source && source !== 'unknown') throw new Error('Checker source mismatch');
  if (/^[a-zA-Z0-9_-]{1,80}$/.test(obs.reason || '')) r.reason = obs.reason;
  if (Number.isInteger(obs.httpStatus) && obs.httpStatus >= 100 && obs.httpStatus < 600) r.httpStatus = obs.httpStatus;
  if (typeof obs.projectId === 'number' && Number.isSafeInteger(obs.projectId) && obs.projectId > 0 ||
      typeof obs.projectId === 'string' && /^[0-9]{1,20}$/.test(obs.projectId)) r.projectId = String(obs.projectId);
  // The stable numeric ID belongs to the originally observed project, not whoever
  // later claims its slug. Only an explicit human re-baseline can accept a replacement.
  const oldId = /^[1-9]\d{0,19}$/.test(String(old?.projectId)) ? String(old.projectId) : undefined;
  const identityMismatch = r.projectId && oldId && r.projectId !== oldId;
  if (identityMismatch) {
    r.status = 'unknown'; r.reason = 'identity_changed'; r.observedProjectId = r.projectId;
    r.projectId = oldId;
  } else if (!r.projectId && oldId && ['unknown','not_found'].includes(r.status)) r.projectId = oldId;
  const uncertain = r.status === 'unknown' || r.status === 'not_found';
  // Only a positive observation may introduce a destination. An inconclusive
  // scan (including a replacement slug) retains evidence for the anchored ID,
  // never the destination of an unrelated or unverified observation.
  const canon = uncertain
    ? oldId && canonicalLink(old.canonicalUrl, source)
    : canonicalLink(obs.canonicalUrl, source);
  if (canon) r.canonicalUrl = canon;
  if (r.status === 'moved' && !canon) throw new Error('Missing verified canonical URL');
  if (uncertain && isArchived(old)) {
    const last = ARCHIVE.has(old.status) ? old.status : old.lastConfirmedArchive;
    r.lastConfirmedArchive = last;
    if (last === 'discontinued' && oldId) {
      const proof = override && oldId === String(override.projectId) ? override.evidenceUrl : old.evidenceUrl;
      if (proof !== undefined) {
        validateEvidence(key, oldId, proof);
        r.evidenceUrl = proof;
      }
    }
  }
  if (r.status === 'not_found') {
    const same = old?.status === 'not_found' && old.httpStatus === r.httpStatus;
    r.firstNotFoundDay = same && safeDay(old.firstNotFoundDay) ? old.firstNotFoundDay : day;
    if (same && safeDay(old.recheckedDay)) r.recheckedDay = old.recheckedDay;
    else if (day > r.firstNotFoundDay) r.recheckedDay = day;
  }
  if (override && ['active','moved'].includes(r.status) && r.projectId === String(override.projectId)) {
    r.status = 'discontinued'; r.reason = 'maintainer_notice'; r.evidenceUrl = override.evidenceUrl;
  }
  return r;
}

function validateState(s) {
  if (!s || s.version !== 1 || !s.projects || typeof s.projects !== 'object' || Array.isArray(s.projects))
    throw new Error('无法识别状态文件，未覆盖。');
  for (const [key,r] of Object.entries(s.projects)) {
    if (!/^(github|greasyfork|unknown):/.test(key) || !r || !STATUSES.has(r.status) && r.status !== 'discontinued' ||
        r.lastConfirmedArchive !== undefined && !ARCHIVE.has(r.lastConfirmedArchive))
      throw new Error('状态记录格式无效，未覆盖。');
  }
  return s;
}

async function auditCatalog(rows, previous = NEW(), options = {}) {
  validateState(previous);
  const overrides = validateOverrides(options.overrides);
  const day = isoDay(options.now || new Date());
  const check = options.check || require('./project-status').checkProject;
  const unique = new Map(rows.map(r => [sourceKey(r), r]));
  const entries = [...unique.entries()].sort(([a],[b]) => cmp(a,b));
  const results = new Array(entries.length), limited = new Set();
  let next = 0;
  async function worker() {
    for (;;) {
      const idx = next++;
      if (idx >= entries.length) break;
      const [key,row] = entries[idx], source = key.split(':',1)[0], url = officialUrl(row);
      let obs;
      if (!url) obs = {source, status:'unknown', reason:'unsupported_source'};
      else if (limited.has(source)) obs = {source,status:'unknown',reason:'provider_rate_limit_skipped'};
      else {
        // Exception = failed scan rather than silently treating an implementation error as a verdict.
        obs = await check(url, {githubToken: options.githubToken, fetchImpl:options.fetchImpl});
        if (obs.httpStatus === 429 || /rate_limit/.test(obs.reason || '')) limited.add(source);
      }
      results[idx] = [key,advance(obs, previous.projects[key], key, day, overrides[key])];
    }
  }
  const n = options.concurrency ?? 3;
  if (!Number.isInteger(n) || n < 1 || n > 8) throw new Error('Invalid concurrency');
  await Promise.all(Array.from({length:n},worker));
  // Never publish a partially swept snapshot after a provider explicitly rate-limits the runner.
  if (limited.size) throw new Error('平台限流；本轮不发布，保留上一版：' + [...limited].sort().join(', '));
  // Don't replace a useful snapshot with mass 401/403/network failures or spurious 404s.
  const grouped = {};
  for (const [key,r] of results) {
    const source = key.split(':',1)[0], c = grouped[source] ||= {total:0, uncertain:0, lost:0};
    c.total++;
    if (['unknown','not_found'].includes(r.status)) {
      c.uncertain++;
      const old = previous.projects[key];
      if (old && !['unknown','not_found'].includes(old.status)) c.lost++;
    }
  }
  for (const [source,c] of Object.entries(grouped)) {
    if (source !== 'unknown' && c.total >= 5 && c.uncertain / c.total >= 0.6 && c.lost / c.total >= 0.2)
      throw new Error('平台大面积不可核实，本轮保留上一版：'+source+' '+c.uncertain+'/'+c.total);
  }
  if (results.length >= 5 && results.every(([,r]) => r.status === 'unknown'))
    throw new Error('所有项目均无法核实，未发布新结果。');
  return {version:1,projects:Object.fromEntries(results)};
}

const LABELS = {
  archived:'平台已归档', disabled:'平台已停用／明确标记删除', deprecated:'作者已标记弃用', discontinued:'维护者明确宣布停止维护', moved:'项目已迁移',
  repeated:'多次未找到公开记录', not_found:'未找到公开记录，待复核',
  identity_changed:'同一地址已指向其他项目，需人工复核', unknown:'暂不能核实', held:'此前已确认归档／停用，本次待复核'
};
const esc = x => String(x).replace(/[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/g,' ')
  .replace(/[\\`*_{}\[\]()<>!|&~@#]/g, c => '&#'+c.charCodeAt(0)+';');
function group(r) {
  if (r.reason === 'identity_changed') return 'identity_changed';
  if (r.lastConfirmedArchive && isArchived(r)) return 'held';
  if (r.status === 'not_found' && r.recheckedDay) return 'repeated';
  return r.status;
}
function summarize(rows, state) {
  const groups = {active:0};
  for (const row of rows) {
    const g = group(state.projects[sourceKey(row)]);
    groups[g] = (groups[g] || 0) + 1;
  }
  return groups;
}
function renderArchive(rows, state) {
  const counts = summarize(rows,state), n = Object.keys(state.projects).length;
  const out = ['# 项目状态与归档','','[返回推荐清单](README.md) · [查看逐项状态](PROJECT_STATUS.json) · [判定规则](PROJECT_STATUS_GUIDE.md)','',
    '共核对 ' + rows.length + ' 条清单记录（' + n + ' 个不同来源）；' + counts.active + ' 条公开元数据正常。可访问不等于功能可用，未更新也不等于停更。','',
    '仅平台明确归档、禁用、标记删除或有维护者明确停维公告的项目移出推荐表；原始分类和条目均保留。迁移、404/410、网络错误及限流不能单独触发归档。',''];
  for (const [g,label] of Object.entries(LABELS)) {
    const subset = rows.filter(row => group(state.projects[sourceKey(row)]) === g);
    if (!subset.length) continue;
    out.push('## '+label+'（'+subset.length+'）','','| 项目 | 原分类 | 依据 |','| --- | --- | --- |');
    for (const row of subset) {
      const r = state.projects[sourceKey(row)], url = officialUrl(row);
      const display = url ? '['+esc(row.name)+']('+url+')' : esc(row.name);
      const canon = canonicalLink(r.canonicalUrl,row.from);
      const m = url && canon && canon.toLowerCase() !== url.toLowerCase()
        ? '['+(['unknown','not_found'].includes(r.status) ? '上次核实的新地址' : '新地址')+']('+canon+')；' : '';
      const h = r.lastConfirmedArchive ? '上次：'+LABELS[r.lastConfirmedArchive]+'；' : '';
      const d = r.firstNotFoundDay ? '；首次 '+r.firstNotFoundDay+(r.recheckedDay?'，复核 '+r.recheckedDay:'') : '';
      const proof = r.evidenceUrl && (r.status === 'discontinued' || r.lastConfirmedArchive === 'discontinued') ?
        '[维护者公告](<'+r.evidenceUrl+'>)；' : '';
      const evidence = r.reason || r.status;
      out.push('| '+display+' | '+esc(row.category)+' | '+h+m+proof+esc(evidence)+(r.httpStatus?'（HTTP '+r.httpStatus+'）':'')+d+' |');
    }
    out.push('');
  }
  return out.join('\n');
}

function readOptional(file) {
  try { return fs.readFileSync(file,'utf8'); }
  catch (e) { if (e.code === 'ENOENT') return null; throw e; }
}

const LOCK = '.project-status-apply.lock';

function applyChanges(lock, changes) {
  if (!changes.length) return;
  const entries = changes.map(([target,data,old]) => ({target,data,name:path.basename(target),exists:old !== null}));
  // Stage both replacements and backups first. The manifest is created last:
  // if it does not exist, no destination has been touched.
  const paths = name => path.join(lock,name);
  for (const {target,data,name,exists} of entries) {
    if (exists) fs.copyFileSync(target, paths(name+'.old'), fs.constants.COPYFILE_EXCL);
    fs.writeFileSync(paths(name+'.new'),data,{flag:'wx'});
  }
  fs.writeFileSync(paths('manifest.tmp'),JSON.stringify(Object.fromEntries(entries.map(e=>[e.name,e.exists])))+'\n',{flag:'wx'});
  fs.renameSync(paths('manifest.tmp'), paths('recovery.json'));
  const installed = [];
  try {
    for (const e of entries) {
      fs.renameSync(paths(e.name+'.new'), e.target);
      installed.push(e);
    }
  } catch (cause) {
    try {
      for (const {target,name,exists} of installed.reverse()) {
        if (exists) {
          fs.copyFileSync(paths(name+'.old'), paths(name+'.restore'), fs.constants.COPYFILE_EXCL);
          fs.renameSync(paths(name+'.restore'),target);
        } else fs.unlinkSync(target);
      }
    } catch (err) {
      const failure = new Error('回滚失败，请按 '+LOCK+'/recovery.json 恢复输出：'+err.message,{cause});
      failure.keepLock = true;
      throw failure;
    }
    throw cause;
  }
}

// Every cooperating reader and writer uses the same exclusive directory lock.
// A crashed owner's recovery data is never stolen. Reserve the cleanup location
// before touching outputs; even its nested 'done' path is shorter than LOCK.
function acquireStatusLock(root) {
  const lock = path.join(root,LOCK);
  try { fs.mkdirSync(lock,{mode:0o700}); }
  catch (e) {
    if (e.code === 'EEXIST') throw new Error('已有或中断的归档操作（--apply、检查或 README），保留现有输出：'+LOCK);
    throw e;
  }
  let cleanup;
  try {
    cleanup = fs.mkdtempSync(path.join(root,'.ps-gc-'));
    fs.writeFileSync(path.join(lock,'owner.json'),JSON.stringify({
      pid:process.pid,host:require('node:os').hostname()
    })+'\n',{flag:'wx'});
  } catch (e) {
    try { fs.rmSync(lock,{recursive:true}); }
    finally { if (cleanup) fs.rmdirSync(cleanup); }
    throw e;
  }
  return {lock, release() {
    // 'done' is absent inside our private directory (also works on Windows).
    // Never delete recovery data while a visible lock still points at it.
    fs.renameSync(lock,path.join(cleanup,'done'));
    fs.rmSync(cleanup,{recursive:true});
  }};
}

// Cleanup failures must not be silently dropped, but they must not replace the
// error that explains why the operation failed either. Callers retry based on
// the original cause; the lock note tells them the workspace still needs care.
function releaseStatusLock(guard, cause) {
  try {
    guard.release();
  } catch (err) {
    const note = '状态锁未能释放，请按 PROJECT_STATUS_GUIDE.md 检查 ' + LOCK + '：' + err.message;
    if (!cause) throw new Error(note, {cause: err});
    throw new Error(cause.message + '；' + note, {cause});
  }
}

function readBaseline(root, forApply) {
  const file = path.join(root,'PROJECT_STATUS.json'), archiveFile = path.join(root,'STATUS_ARCHIVE.md');
  if (forApply) for (const name of [file,archiveFile]) {
    const stat = fs.lstatSync(name,{throwIfNoEntry:false});
    if (stat && !stat.isFile()) throw new Error('拒绝替换非普通输出文件：'+name);
  }
  return {file,archiveFile,oldJSON:readOptional(file),oldArchive:readOptional(archiveFile)};
}

async function run(root, mode='preview', options={}) {
  if (!['preview','apply','check'].includes(mode)) throw new Error('Unknown mode');
  const guard = acquireStatusLock(root);
  if (mode !== 'apply') {
    let baseline;
    try { baseline = readBaseline(root,false); }
    catch (e) { releaseStatusLock(guard,e); throw e; }
    releaseStatusLock(guard);
    // Both inputs are from one generation. The offline/network scan operates
    // on those bytes and does not hold the lock or modify generated files.
    return scan(root,options,baseline);
  }
  let result;
  try { result = await scan(root,options,readBaseline(root,true),guard.lock); }
  catch (e) {
    if (e.keepLock !== true) releaseStatusLock(guard,e);
    throw e;
  }
  releaseStatusLock(guard);
  return result;
}

async function scan(root,options,{file,archiveFile,oldJSON,oldArchive},lock) {
  const rows = readCatalog(root);
  const rawOverrides = readOptional(path.join(root,'PROJECT_STATUS_OVERRIDES.json'));
  const overrides = rawOverrides === null ? NEW() : JSON.parse(rawOverrides);
  const state = await auditCatalog(rows, oldJSON === null ? NEW() : JSON.parse(oldJSON), {...options,overrides});
  const json = JSON.stringify(state,null,2)+'\n', md = renderArchive(rows,state);
  const changes = [[file,json,oldJSON],[archiveFile,md,oldArchive]].filter(([,data,old]) => data !== old);
  if (lock) applyChanges(lock,changes);
  return {total:rows.length,unique:Object.keys(state.projects).length,counts:summarize(rows,state),changed:changes.map(x=>path.basename(x[0]))};
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const mode = args.length === 0 ? 'preview' : args.length === 1 && {'--check':'check','--apply':'apply'}[args[0]];
  if (!mode) { console.error('Usage: node src/archive-projects.js [--check|--apply]'); process.exitCode=2; }
  else run(process.cwd(),mode,{githubToken:process.env.GITHUB_TOKEN}).then(result => {
    console.log(JSON.stringify(result)); if (mode === 'check' && result.changed.length) process.exitCode=1;
  }).catch(e => { console.error(e.message); process.exitCode=1; });
}
module.exports = {STATUS_APPLY_LOCK:LOCK,acquireStatusLock,releaseStatusLock,validateState,sourceKey,isArchived,officialUrl,readCatalog,auditCatalog,renderArchive,summarize,run};
