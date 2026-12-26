'use strict';
// Release changelog 生成器：对比上一版 tag 与当前 projects/ 数据，
// 算出本版的新增 / 删除 / 迁移 / 隐藏 / 恢复显示，并决定版本号。
//
// 隐藏判定与 lib/projects.ts 的构建期逻辑保持一致（90 天未更新且
// detail 快照在 21 天内、未设 staleExempt）。区别只在评估日期：
// 上一版按上一 tag 的打标日期评估，当前版按今天评估——这样即使
// 没有新提交、纯粹是时间流逝让项目跨过 90 天线，也能算出新隐藏
// 的条目（release workflow 每周二定时跑就是为了抓这种情况）。
//
// 用法：
//   node src/release-changelog.js [--bump auto|minor|patch] [--force]
//     [--prev-tag vX.Y.Z|none] [--version X.Y.Z] [--ref HEAD]
//     [--date YYYY-MM-DD] [--notes-out release-notes.md]
// 无上一 tag 时为基线版：版本号取 package.json，changelog 只写
// 在架/隐藏总数，不把全部存量条目列成「新增」。
// 结果以 JSON 打到 stdout；在 GitHub Actions 中另写 $GITHUB_OUTPUT。
const { execFileSync } = require('child_process');
const fs = require('fs');

const SITE = 'https://bilibili.devs.dev';
const REPO = 'https://github.com/degen-era/awesome-bilibili-extra';
const STALE_DAYS = 90;
const DETAIL_MAX_AGE_DAYS = 21;
const SECTION_CAP = 100;

function git(args, input) {
  return execFileSync('git', args, {
    input,
    maxBuffer: 64 * 1024 * 1024,
  });
}
const gitText = (args) => git(args).toString('utf8').trim();

// ---- 隐藏判定（与 lib/projects.ts staleInfo 同口径） ----
function staleInfo(p, evalMs) {
  const st = (p.detail && p.detail.stats) || {};
  const dates = [st.pushedAt, st.latestRelease && st.latestRelease.publishedAt]
    .filter((d) => d && !Number.isNaN(Date.parse(d)))
    .sort();
  const lastUpdate = dates.length ? dates[dates.length - 1] : null;
  const days = lastUpdate
    ? Math.floor((evalMs - Date.parse(lastUpdate)) / 86400e3)
    : null;
  const fetchedAt = p.detail && p.detail.fetchedAt;
  const dataAge =
    fetchedAt && !Number.isNaN(Date.parse(fetchedAt))
      ? Math.floor((evalMs - Date.parse(fetchedAt)) / 86400e3)
      : null;
  const stale =
    p.staleExempt !== true &&
    days != null &&
    days > STALE_DAYS &&
    dataAge != null &&
    dataAge <= DETAIL_MAX_AGE_DAYS;
  return { stale, lastUpdate, staleDays: days };
}

// ---- 版本号 ----
function parseSemver(tag) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(tag || '');
  return m ? m.slice(1).map(Number) : null;
}
function bumpVersion(version, bump) {
  const [major, minor, patch] = parseSemver(version);
  return bump === 'minor'
    ? `${major}.${minor + 1}.0`
    : `${major}.${minor}.${patch + 1}`;
}
function latestTag(tags) {
  return tags
    .map((t) => ({ t, v: parseSemver(t) }))
    .filter((x) => x.v)
    .sort((a, b) => a.v[0] - b.v[0] || a.v[1] - b.v[1] || a.v[2] - b.v[2])
    .pop()?.t;
}

// ---- 读取某个 ref 下的全部 project.json ----
function loadProjects(ref) {
  const paths = gitText(['ls-tree', '-r', '--name-only', ref, '--', 'projects'])
    .split('\n')
    .filter((p) => /^projects\/[^_/][^/]*\/project\.json$/.test(p));
  const out = git(
    ['cat-file', '--batch'],
    paths.map((p) => `${ref}:${p}`).join('\n') + '\n',
  );
  const projects = new Map();
  let offset = 0;
  for (const p of paths) {
    const nl = out.indexOf(0x0a, offset);
    const header = out.toString('utf8', offset, nl);
    const size = Number(header.split(' ')[2]);
    if (!Number.isFinite(size)) throw new Error(`读取 ${ref}:${p} 失败：${header}`);
    const body = out.toString('utf8', nl + 1, nl + 1 + size);
    const proj = JSON.parse(body);
    projects.set(proj.slug, proj);
    offset = nl + 1 + size + 1; // 内容后跟一个换行
  }
  return projects;
}

function tagDate(tag) {
  // annotated tag 取打标日期（同一 commit 上一周后打的新 tag 也算新评估点）；
  // lightweight tag 没有 taggerdate，退回 commit 日期。
  const tagger = gitText([
    'for-each-ref', `refs/tags/${tag}`, '--format=%(taggerdate:iso-strict)',
  ]);
  if (tagger) return Date.parse(tagger);
  return Date.parse(gitText(['log', '-1', '--format=%cI', `${tag}^{commit}`]));
}

// ---- 两版数据 diff ----
function diffProjects(prev, curr, prevMs, currMs) {
  const d = {
    added: [], removed: [], migrated: [], renamed: [],
    hidden: [], unhidden: [], updated: [],
  };
  for (const [slug, p] of curr) {
    if (!prev.has(slug)) d.added.push({ slug, p, stale: staleInfo(p, currMs) });
  }
  for (const [slug, p] of prev) {
    if (!curr.has(slug)) d.removed.push({ slug, p, stale: staleInfo(p, prevMs) });
  }
  for (const [slug, p] of curr) {
    const old = prev.get(slug);
    if (!old) continue;
    const before = staleInfo(old, prevMs);
    const now = staleInfo(p, currMs);
    let listed = false;
    if (old.link !== p.link || old.from !== p.from) {
      d.migrated.push({ slug, old, p });
      listed = true;
    } else if (old.name !== p.name) {
      d.renamed.push({ slug, old, p });
      listed = true;
    }
    if (!before.stale && now.stale) d.hidden.push({ slug, p, stale: now });
    if (before.stale && !now.stale) d.unhidden.push({ slug, p, stale: now });
    // detail/assets/tags/icons 的变化不算列表变更（enrich 周更只改 detail，
    // 不能每周刷一版）；描述/分类/状态变了才算条目更新。
    const changed = ['description', 'category', 'status']
      .filter((k) => old[k] !== p[k]);
    if (changed.length && !listed) d.updated.push({ slug, p, changed });
  }
  const byName = (a, b) => a.p.name.localeCompare(b.p.name);
  for (const list of Object.values(d)) list.sort(byName);
  return d;
}
const diffCount = (d) => Object.values(d).reduce((n, l) => n + l.length, 0);

// ---- changelog 渲染 ----
const esc = (s) => String(s).replace(/([[\]])/g, '\\$1');
const projectUrl = (p) =>
  p.from === 'greasyfork'
    ? `https://greasyfork.org/zh-CN/scripts/${p.link}`
    : `https://github.com/${p.link}`;
const detailUrl = (slug) => `${SITE}/projects/${slug}/`;
const dateOnly = (s) => (s ? String(s).slice(0, 10) : '—');

function section(title, items, line) {
  if (!items.length) return '';
  const shown = items.slice(0, SECTION_CAP).map(line);
  if (items.length > SECTION_CAP) {
    shown.push(`- ……等共 ${items.length} 个，完整名单见下方 compare 链接`);
  }
  return `\n## ${title}（${items.length}）\n\n${shown.join('\n')}\n`;
}

function counts(projects, evalMs) {
  let hidden = 0;
  for (const p of projects.values()) if (staleInfo(p, evalMs).stale) hidden++;
  return { total: projects.size, hidden, visible: projects.size - hidden };
}

function renderNotes({ version, prevTag, prevMs, curr, currMs, diff, baseline, forced }) {
  const c = counts(curr, currMs);
  const lines = [
    `在架 ${c.visible} 个 · 隐藏 ${c.hidden} 个（超过 ${STALE_DAYS} 天未更新，详情页保留）· 总计 ${c.total} 个。`,
    '',
    `清单站点：<${SITE}/>`,
  ];
  if (baseline) {
    lines.push(
      '',
      '首个正式发版，作为后续版本的对比基线：之后每次新增收录、隐藏/恢复显示、',
      '删除、迁移都会自动发一版，changelog 里逐条列明。',
    );
    return lines.join('\n') + '\n';
  }
  if (forced && diffCount(diff) === 0) {
    lines.push('', '手动发版，本版无列表变更。');
  }
  let body = '';
  body += section('新增收录', diff.added, ({ slug, p, stale }) =>
    `- [${esc(p.name)}](${projectUrl(p)}) — ${p.description}` +
    `（[详情页](${detailUrl(slug)})${stale.stale ? '，收录时已超过 90 天未更新，暂隐藏' : ''}）`);
  body += section('新隐藏', diff.hidden, ({ slug, p, stale }) =>
    `- [${esc(p.name)}](${projectUrl(p)}) — 上游最后更新 ${dateOnly(stale.lastUpdate)}，` +
    `已超过 ${STALE_DAYS} 天（[详情页](${detailUrl(slug)})保留）`);
  body += section('恢复显示', diff.unhidden, ({ slug, p, stale }) =>
    `- [${esc(p.name)}](${projectUrl(p)}) — 上游恢复更新（最后更新 ${dateOnly(stale.lastUpdate)}），` +
    `重新回到清单（[详情页](${detailUrl(slug)})）`);
  body += section('删除', diff.removed, ({ p, stale }) =>
    `- [${esc(p.name)}](${projectUrl(p)})${stale.stale ? '（删除前已隐藏）' : ''}`);
  body += section('迁移', diff.migrated, ({ slug, old, p }) =>
    `- [${esc(p.name)}](${projectUrl(p)}) — 链接由 ${projectUrl(old)} 迁至 ${projectUrl(p)}` +
    `（[详情页](${detailUrl(slug)})不变）`);
  body += section('改名', diff.renamed, ({ slug, old, p }) =>
    `- ${esc(old.name)} → [${esc(p.name)}](${projectUrl(p)})（[详情页](${detailUrl(slug)})）`);
  body += section('条目更新', diff.updated, ({ slug, p, changed }) =>
    `- [${esc(p.name)}](${projectUrl(p)}) — ${changed.join('、')} 已更新（[详情页](${detailUrl(slug)})）`);
  lines.push(body);
  if (prevTag) {
    lines.push(
      `对比上一版 [${prevTag}](${REPO}/releases/tag/${prevTag})` +
      `（${new Date(prevMs).toISOString().slice(0, 10)}）：` +
      `${REPO}/compare/${prevTag}...v${version}`,
    );
  }
  return lines.join('\n') + '\n';
}

function releaseTitle(version, diff, baseline) {
  if (baseline) return `v${version} — 首个正式发版（基线）`;
  const parts = [];
  if (diff.added.length) parts.push(`新增 ${diff.added.length}`);
  if (diff.hidden.length) parts.push(`隐藏 ${diff.hidden.length}`);
  if (diff.unhidden.length) parts.push(`恢复 ${diff.unhidden.length}`);
  if (diff.removed.length) parts.push(`删除 ${diff.removed.length}`);
  if (diff.migrated.length) parts.push(`迁移 ${diff.migrated.length}`);
  if (diff.renamed.length) parts.push(`改名 ${diff.renamed.length}`);
  if (diff.updated.length) parts.push(`更新 ${diff.updated.length}`);
  return `v${version}${parts.length ? ` — ${parts.join(' · ')}` : ''}`;
}

// ---- CLI ----
function parseArgs(argv) {
  const args = { bump: 'auto', force: false, ref: 'HEAD', notesOut: 'release-notes.md' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--force') args.force = true;
    else if (a === '--bump') args.bump = argv[++i];
    else if (a === '--prev-tag') args.prevTag = argv[++i];
    else if (a === '--version') args.version = argv[++i];
    else if (a === '--ref') args.ref = argv[++i];
    else if (a === '--date') args.date = argv[++i];
    else if (a === '--notes-out') args.notesOut = argv[++i];
    else throw new Error(`未知参数：${a}`);
  }
  if (!['auto', 'minor', 'patch'].includes(args.bump)) {
    throw new Error(`--bump 只能是 auto/minor/patch，收到 ${args.bump}`);
  }
  if (args.version && !parseSemver(args.version)) {
    throw new Error(`--version 不是合法版本号：${args.version}`);
  }
  return args;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const currMs = args.date ? Date.parse(`${args.date}T00:00:00Z`) : Date.now();
  const curr = loadProjects(args.ref);

  let prevTag = args.prevTag;
  if (prevTag === undefined) {
    prevTag = latestTag(gitText(['tag', '--list', 'v*.*.*']).split('\n').filter(Boolean));
  }
  if (prevTag === 'none') prevTag = null;

  const baseline = !prevTag;
  let version = args.version;
  let diff = null;
  let prevMs = null;
  if (baseline) {
    if (!version) {
      version = JSON.parse(gitText(['show', `${args.ref}:package.json`])).version;
      if (!parseSemver(version)) throw new Error(`package.json version 不合法：${version}`);
    }
  } else {
    prevMs = tagDate(prevTag);
    diff = diffProjects(loadProjects(prevTag), curr, prevMs, currMs);
    if (!version) {
      const bump = args.bump === 'auto'
        ? (diff.added.length ? 'minor' : 'patch')
        : args.bump;
      version = bumpVersion(prevTag, bump);
    }
  }

  const changes = baseline ? 0 : diffCount(diff);
  const shouldRelease = baseline || changes > 0 || args.force;
  const notes = renderNotes({
    version, prevTag, prevMs, curr, currMs, diff, baseline, forced: args.force,
  });
  fs.writeFileSync(args.notesOut, notes);

  const result = {
    should_release: shouldRelease,
    version,
    tag: `v${version}`,
    title: releaseTitle(version, diff || {}, baseline),
    baseline,
    prev_tag: prevTag,
    changes,
    counts: baseline ? {} : Object.fromEntries(
      Object.entries(diff).map(([k, v]) => [k, v.length])),
    notes_file: args.notesOut,
  };
  console.log(JSON.stringify(result, null, 2));
  if (process.env.GITHUB_OUTPUT) {
    fs.appendFileSync(process.env.GITHUB_OUTPUT, [
      `should_release=${result.should_release}`,
      `version=${result.version}`,
      `tag=${result.tag}`,
      `title=${result.title}`,
      `notes_file=${result.notes_file}`,
      '',
    ].join('\n'));
  }
}

if (require.main === module) main();

module.exports = {
  staleInfo, parseSemver, bumpVersion, latestTag,
  diffProjects, diffCount, renderNotes, releaseTitle, counts,
};
