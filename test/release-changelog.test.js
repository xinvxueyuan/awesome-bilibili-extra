'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  staleInfo, bumpVersion, latestTag, diffProjects, diffCount, renderNotes,
} = require('../src/release-changelog');

const DAY = 86400e3;
const NOW = Date.parse('2026-12-27T00:00:00Z');
const iso = (ms) => new Date(ms).toISOString();

function proj(slug, extra = {}) {
  return {
    slug, name: slug, link: `owner/${slug}`, from: 'github',
    description: 'desc', category: 'other', status: 'active',
    detail: {
      fetchedAt: iso(NOW - DAY).slice(0, 10),
      stats: { pushedAt: iso(NOW - 10 * DAY) },
    },
    ...extra,
  };
}
const staleProj = (slug, extra = {}) => proj(slug, {
  detail: {
    fetchedAt: iso(NOW - DAY).slice(0, 10),
    stats: { pushedAt: iso(NOW - 200 * DAY) },
  },
  ...extra,
});
const mapOf = (...ps) => new Map(ps.map((p) => [p.slug, p]));

test('staleInfo 与 lib/projects.ts 同口径：90/91 天、快照 21/22 天、豁免', () => {
  const at = (pushedDays, fetchedDays, extra = {}) => proj('a', {
    detail: {
      fetchedAt: iso(NOW - fetchedDays * DAY).slice(0, 10),
      stats: { pushedAt: iso(NOW - pushedDays * DAY) },
    },
    ...extra,
  });
  assert.equal(staleInfo(at(90, 1), NOW).stale, false);
  assert.equal(staleInfo(at(91, 1), NOW).stale, true);
  assert.equal(staleInfo(at(200, 21), NOW).stale, true);
  assert.equal(staleInfo(at(200, 22), NOW).stale, false); // 快照太旧不误藏
  assert.equal(staleInfo(at(200, 1, { staleExempt: true }), NOW).stale, false);
  assert.equal(staleInfo(proj('a', { detail: undefined }), NOW).stale, false);
  // latestRelease 比 pushedAt 新时取较新者
  const rel = proj('a', {
    detail: {
      fetchedAt: iso(NOW - DAY).slice(0, 10),
      stats: {
        pushedAt: iso(NOW - 200 * DAY),
        latestRelease: { tag: 'v1', publishedAt: iso(NOW - 5 * DAY) },
      },
    },
  });
  assert.equal(staleInfo(rel, NOW).stale, false);
});

test('版本号：minor/patch 递增，latestTag 取最高 semver', () => {
  assert.equal(bumpVersion('v1.1.0', 'minor'), '1.2.0');
  assert.equal(bumpVersion('1.1.0', 'patch'), '1.1.1');
  assert.equal(latestTag(['v1.1.0', 'v1.10.0', 'v1.2.3', 'nightly']), 'v1.10.0');
  assert.equal(latestTag([]), undefined);
});

test('diff：新增/删除/迁移/改名/隐藏/恢复，detail-only 变化不算', () => {
  const prev = mapOf(
    proj('keep'),
    proj('gone'),
    proj('move'),
    proj('rename'),
    proj('will-hide', {
      detail: {
        fetchedAt: iso(NOW - 8 * DAY).slice(0, 10),
        stats: { pushedAt: iso(NOW - 95 * DAY) },
      },
    }),
    staleProj('will-show'),
    proj('enriched'),
  );
  const curr = mapOf(
    proj('keep'),
    proj('brand-new'),
    proj('move', { link: 'new-owner/move' }),
    proj('rename', { name: '新名字' }),
    // 上一版评估日（7 天前）时 pushedAt 距今 88 天未隐藏，今天 95 天隐藏
    proj('will-hide', {
      detail: {
        fetchedAt: iso(NOW - DAY).slice(0, 10),
        stats: { pushedAt: iso(NOW - 95 * DAY) },
      },
    }),
    proj('will-show'), // 上游恢复更新
    proj('enriched', {
      detail: {
        fetchedAt: iso(NOW).slice(0, 10),
        stats: { pushedAt: iso(NOW - 2 * DAY), stars: 999 },
      },
    }),
  );
  const d = diffProjects(prev, curr, NOW - 7 * DAY, NOW);
  assert.deepEqual(d.added.map((x) => x.slug), ['brand-new']);
  assert.deepEqual(d.removed.map((x) => x.slug), ['gone']);
  assert.deepEqual(d.migrated.map((x) => x.slug), ['move']);
  assert.deepEqual(d.renamed.map((x) => x.slug), ['rename']);
  assert.deepEqual(d.hidden.map((x) => x.slug), ['will-hide']);
  assert.deepEqual(d.unhidden.map((x) => x.slug), ['will-show']);
  assert.equal(d.updated.length, 0);
  assert.equal(diffCount(d), 6);
});

test('纯时间流逝隐藏：数据不变，评估日期推进一周也能算出', () => {
  const p = proj('aging', {
    detail: {
      fetchedAt: iso(NOW - DAY).slice(0, 10),
      stats: { pushedAt: iso(NOW - 93 * DAY) },
    },
  });
  const d = diffProjects(mapOf(p), mapOf(p), NOW - 7 * DAY, NOW);
  assert.deepEqual(d.hidden.map((x) => x.slug), ['aging']);
});

test('renderNotes：基线只写总数，非基线逐条列明', () => {
  const curr = mapOf(proj('a'), staleProj('b'));
  const base = renderNotes({
    version: '1.1.0', prevTag: null, prevMs: null, curr, currMs: NOW,
    diff: null, baseline: true, forced: false,
  });
  assert.match(base, /在架 1 个 · 隐藏 1 个/);
  assert.match(base, /基线/);
  assert.doesNotMatch(base, /## 新增收录/);

  const diff = diffProjects(mapOf(proj('a')), curr, NOW - 7 * DAY, NOW);
  const notes = renderNotes({
    version: '1.2.0', prevTag: 'v1.1.0', prevMs: NOW - 7 * DAY, curr,
    currMs: NOW, diff, baseline: false, forced: false,
  });
  assert.match(notes, /## 新增收录（1）/);
  assert.match(notes, /compare\/v1\.1\.0\.\.\.v1\.2\.0/);
});
