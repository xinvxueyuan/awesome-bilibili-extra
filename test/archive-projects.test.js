'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {sourceKey,isArchived,officialUrl,readCatalog,auditCatalog,renderArchive,run} =
  require('../src/archive-projects');

const gh = (repo, extra={}) => ({from:'github',link:'Demo/'+repo,category:'工具',name:repo,...extra});
const gf = {from:'greasyfork',link:'25718',category:'脚本',name:'旧脚本'};
const old = {version:1,projects:{}};
const active = {status:'active',source:'github',reason:'public_repository',projectId:'42',httpStatus:200};
const fixed = (status,fields={}) => async () => ({...active,status,...fields});
const observe = async (rows, check, previous=old, extras={}) =>
  auditCatalog(rows,previous,{check, now:'2026-12-10',...extras});
const proof = {status:'discontinued',projectId:'42',evidenceUrl:
  'https://github.com/demo/test/blob/'+'a'.repeat(40)+'/README.md',reviewedOn:'2026-12-03'};
const overrides = (key,o) => ({version:1,projects:{[key]:o}});

test('read every RAW_DATA row, including duplicate cross-list projects', () => {
  const rows = readCatalog(path.resolve(__dirname,'..'));
  assert.ok(rows.length>0);
  assert.ok(rows.every(r => r.category && sourceKey(r) && r.name));
});
test('normalize trusted source pairs, never convert unknown or unsafe entries to network URLs', async () => {
  const unsafe = ['demo/..','demo/a?b','demo/a/b','../test','owner/%2F','one/two\n/three','a/b#x','x/@evil.com'];
  const rows = unsafe.map(link=>gh('test',{link}));
  rows.push({...gf,link:'12:34'},{...gf,from:'https://localhost'});
  for (const r of rows) {assert.equal(officialUrl(r),null); assert.match(sourceKey(r),/^unknown:/);}
  const unchecked = await observe(rows.slice(0,2), async()=>assert.fail('must not fetch'));
  assert.ok(Object.values(unchecked.projects).every(r=>r.status==='unknown'&&!isArchived(r)));
  assert.equal(sourceKey(gh('Example')),sourceKey(gh('example')));
  assert.equal(officialUrl(gf),'https://greasyfork.org/zh-CN/scripts/25718');
});
test('deterministic state: deduplicate requests but keep all original categories', async () => {
  const rows = [gh('B'),gh('A'),gh('a',{category:'二次收录'})]; let calls=0;
  const check = async()=>{calls++;return {...active,status:'archived',reason:'github_archived'};};
  const first=await observe(rows,check); assert.equal(calls,2);
  assert.deepEqual(Object.keys(first.projects),['github:demo/a','github:demo/b']);
  assert.deepEqual(first,await observe(rows,check,first,{now:'2027-06-12'}));
  const md=renderArchive(rows,first);
  assert.match(md,/3 条清单记录（2 个不同来源）/); assert.match(md,/二次收录/);
});
test('404/410 never imply archival, even after independent UTC dates; recovery clears all counters', async () => {
  const rows=[gh('absent')], key=sourceKey(rows[0]);
  const check=async()=>({status:'not_found',source:'github',reason:'public_metadata_not_found',httpStatus:404});
  let a=await observe(rows,check);
  assert.ok(!a.projects[key].recheckedDay);
  assert.deepEqual(a,await observe(rows,check,a));
  a=await observe(rows,check,a,{now:'2026-12-11'});
  assert.equal(a.projects[key].recheckedDay,'2026-12-11'); assert.equal(isArchived(a.projects[key]),false);
  assert.deepEqual(a,await observe(rows,check,a,{now:'2026-12-12'})); // No timestamp churn.
  assert.match(renderArchive(rows,a),/多次未找到公开记录/);
  const resumed=await observe(rows,fixed('active'),a);assert.ok(!resumed.projects[key].firstNotFoundDay);
  const missingAgain=await observe(rows,check,resumed);
  assert.ok(!missingAgain.projects[key].recheckedDay);
});
test('archived or disabled persists on uncertain poll, releases on positive recovery, and catalog removal drops stale keys',async()=>{
  for (const s of ['archived','disabled','deprecated']) {
    const rows=[gh('sample')], key=sourceKey(rows[0]), confirmed=await observe(rows,fixed(s));
    for(const st of ['unknown','not_found']) {
      const pending=await observe(rows,async()=>({status:st,reason:'invalid_metadata'}),confirmed);
      assert.ok(isArchived(pending.projects[key]));assert.equal(pending.projects[key].lastConfirmedArchive,s);
      const resumed=await observe(rows,fixed('active'),pending);assert.equal(isArchived(resumed.projects[key]),false);
      assert.ok(!resumed.projects[key].lastConfirmedArchive);
    }
    const other=await observe([gh('other')],fixed('active'),confirmed);assert.equal(other.projects[key],undefined);
  }
});
test('anchor immutable project IDs across temporary failures and reject slug reuse',async()=>{
  const rows=[gh('project')],key=sourceKey(rows[0]);
  for(const s of ['active','archived']) {
    const anchor=await observe(rows,fixed(s));
    const gone=await observe(rows,async()=>({status:'not_found',httpStatus:404}),anchor);
    assert.equal(gone.projects[key].projectId,'42');
    const replaced=await observe(rows,fixed(s==='active'?'archived':'active',{projectId:'747'}),gone);
    assert.deepEqual([replaced.projects[key].status,replaced.projects[key].reason,
      replaced.projects[key].projectId,replaced.projects[key].observedProjectId],['unknown','identity_changed','42','747']);
    assert.equal(isArchived(replaced.projects[key]),s==='archived');
    assert.match(renderArchive(rows,replaced),/同一地址已指向其他项目/);
    assert.equal((await observe(rows,fixed('active'),replaced)).projects[key].status,'active');
  }
});
test('moved is reported without hiding the only source link; untrusted markup is escaped',async()=>{
  const rows=[gh('Original',{name:'<img> | [x](javascript:bad) @mention',category:'X\n# hacked'})];
  const s=await observe(rows,fixed('moved',{canonicalUrl:'https://github.com/Moved/Repo'}));
  assert.equal(isArchived(s.projects[sourceKey(rows[0])]),false);
  const md=renderArchive(rows,s);
  assert.match(md,/https:\/\/github.com\/Moved\/Repo/);assert.doesNotMatch(md,/<img>|\[x\]\(javascript:|@mention|\n# hacked/);
  await assert.rejects(()=>observe(rows,fixed('moved',{canonicalUrl:'https://example.net/phish'})),/canonical/);
});
test('do not classify a maintainer notice without both a pinned same-project URL and same ID',async()=>{
  const rows=[gh('test')],key=sourceKey(rows[0]),good=overrides(key,proof);
  let a=await observe(rows,fixed('active'),old,{overrides:good});assert.equal(a.projects[key].status,'discontinued');
  assert.match(renderArchive(rows,a),/维护者公告/);assert.ok(isArchived(a.projects[key]));
  assert.equal((await observe(rows,fixed('active',{projectId:'43'}),old,{overrides:good})).projects[key].status,'active');
  a=await observe(rows,async()=>({status:'unknown'}),a,{overrides:good});
  assert.ok(isArchived(a.projects[key]));assert.equal(a.projects[key].projectId,'42');
  assert.ok(!isArchived((await observe(rows,fixed('active'),a)).projects[key]));
  for(const u of [proof.evidenceUrl.replace('demo/test','other/test'), 'https://evil.test/README',proof.evidenceUrl+'?private=1']) {
    await assert.rejects(()=>observe(rows,fixed('active'),old,{overrides:overrides(key,{...proof,evidenceUrl:u})}));
  }
});
test('Greasy Fork override is restricted to original script ID; validate actual curated notices',async()=>{
  const key=sourceKey(gf), item={...proof,projectId:'25718',evidenceUrl:'https://greasyfork.org/zh-CN/scripts/25718'};
  const check=async()=>({source:'greasyfork',status:'active',projectId:'25718',httpStatus:200});
  assert.ok(isArchived((await observe([gf],check,old,{overrides:overrides(key,item)})).projects[key]));
  await assert.rejects(()=>observe([gf],check,old,{overrides:overrides(key,{...item,evidenceUrl:item.evidenceUrl+'99'})}));
  const file=path.resolve(__dirname,'../PROJECT_STATUS_OVERRIDES.json');
  if(fs.existsSync(file)) await observe([gf],check,old,{overrides:JSON.parse(fs.readFileSync(file,'utf8'))});
});
test('rate limit or broad loss of previously verifiable evidence aborts publication',async()=>{
  const rows=Array.from({length:10},(_,i)=>gh('r'+i)), prior=await observe(rows,fixed('active'));
  let calls=0; await assert.rejects(()=>observe(rows,async()=>{calls++;return {status:'unknown',httpStatus:429,reason:'rate_limited'};},
    prior,{concurrency:1}),/限流/); assert.equal(calls,1);
  await assert.rejects(()=>observe(rows,async()=>({status:'unknown',httpStatus:403,reason:'access_denied'}),prior),/大面积不可核实/);
  await assert.rejects(()=>observe(rows,()=>Promise.reject(new Error('programming fault')),prior),/programming fault/);
});
test('preview and check do not write; --apply is non-destructive and idempotent', async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'project-archive-test-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true})); const raw=path.join(dir,'RAW_DATA','demo.yml');
  fs.mkdirSync(path.dirname(raw));const original='- name: Example\n  from: github\n  link: Demo/Example\n';
  fs.writeFileSync(raw,original);
  const opts={check:fixed('archived'),now:'2026-12-10'};
  for (const mode of ['preview','check']) {assert.equal((await run(dir,mode,opts)).changed.length,2);assert.deepEqual(fs.readdirSync(dir),['RAW_DATA']);}
  await run(dir,'apply',opts);assert.deepEqual((await run(dir,'apply',opts)).changed,[]);
  assert.match(fs.readFileSync(path.join(dir,'STATUS_ARCHIVE.md'),'utf8'),/平台已归档/);
  assert.equal(fs.readFileSync(raw,'utf8'),original);
  const last=fs.readFileSync(path.join(dir,'PROJECT_STATUS.json'),'utf8');
  fs.writeFileSync(raw,'- malformed\n');
  await assert.rejects(()=>run(dir,'apply',opts),/无效项目/);
  assert.equal(fs.readFileSync(path.join(dir,'PROJECT_STATUS.json'),'utf8'),last);
});

test('inconclusive checks retain the original discontinuation proof after the override is removed',async()=>{
  const rows=[gh('test')], key=sourceKey(rows[0]);
  let state=await observe(rows,fixed('active'),old,{overrides:overrides(key,proof)});
  for (const obs of [{status:'not_found',httpStatus:404},{status:'unknown'}, {...active,projectId:'73'}]) {
    state=await observe(rows,async()=>obs,state);
    const r=state.projects[key];
    assert.equal(r.lastConfirmedArchive,'discontinued');
    assert.equal(r.projectId,'42');
    assert.equal(r.evidenceUrl,proof.evidenceUrl);
    assert.equal(isArchived(r),true);
    assert.ok(renderArchive(rows,state).includes(proof.evidenceUrl));
  }
  assert.equal(state.projects[key].observedProjectId,'73');
  // A new, positive check of that same ID (without the override) releases the hold.
  state=await observe(rows,fixed('active'),state);
  assert.equal(isArchived(state.projects[key]),false);
  assert.equal(state.projects[key].evidenceUrl,undefined);
});

test('moved destinations survive unknown/404 and slug reuse as last-verified links; confirmed new data replaces them',async()=>{
  const rows=[gh('test')], key=sourceKey(rows[0]), original='https://github.com/New/Name';
  let state=await observe(rows,fixed('moved',{canonicalUrl:original}));
  for(const obs of [{status:'unknown'}, {status:'not_found',httpStatus:404},
    {...active,projectId:'71',canonicalUrl:'https://github.com/Wrong/Identity'}]) {
    state=await observe(rows,async()=>obs,state);
    assert.equal(state.projects[key].canonicalUrl,original);
    assert.equal(isArchived(state.projects[key]),false);
    assert.ok(renderArchive(rows,state).includes('[上次核实的新地址]('+original+')'));
    assert.doesNotMatch(renderArchive(rows,state),/Wrong\/Identity/);
  }
  assert.equal(state.projects[key].reason,'identity_changed');
  const confirmed=await observe(rows,fixed('archived',{canonicalUrl:original}),state);
  assert.ok(renderArchive(rows,confirmed).includes('[新地址]('+original+')'));
  const returned=await observe(rows,fixed('active',{canonicalUrl:'https://github.com/Demo/test'}),state);
  assert.doesNotMatch(renderArchive(rows,returned),/New\/Name|上次核实/);
});

function outputFixture(t) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'project-apply-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  fs.mkdirSync(path.join(dir,'RAW_DATA'));
  fs.writeFileSync(path.join(dir,'RAW_DATA','demo.yml'),'- name: Example\n  from: github\n  link: Demo/Example\n');
  return dir;
}

test('one apply owns the entire read/audit/write cycle and an interrupted checkout is not silently reused',async t=>{
  const dir=outputFixture(t), lock=path.join(dir,'.project-status-apply.lock');
  let release, started;
  const entered=new Promise(r=>{started=r;});
  const gate=new Promise(r=>{release=r;});
  const first=run(dir,'apply',{check:async()=>{started();await gate;return active;}});
  await entered;
  try {
    for (const mode of ['apply','preview','check'])
      await assert.rejects(()=>run(dir,mode,{check:async()=>assert.fail('no checks')}),/--apply/);
    assert.ok(fs.existsSync(path.join(lock,'owner.json')));
  } finally {release(); await first;}
  assert.ok(!fs.existsSync(lock));
});

test('second replacement failure rolls back both a new and a previous snapshot then releases the lock', async t=>{
  for (const previous of [true,false]) {
    const dir=outputFixture(t), json=path.join(dir,'PROJECT_STATUS.json'), md=path.join(dir,'STATUS_ARCHIVE.md');
    if (previous) await run(dir,'apply',{check:fixed('active')});
    const read=p=>fs.existsSync(p) ? fs.readFileSync(p) : null;
    const originals=[read(json),read(md)];
    const rename=fs.renameSync;
    const fault=t.mock.method(fs,'renameSync',(a,b)=>{
      if (a.endsWith('STATUS_ARCHIVE.md.new') && b===md) throw new Error('simulated second rename failure');
      return rename(a,b);
    });
    try {
      await assert.rejects(()=>run(dir,'apply',{check:fixed('archived')}),/second rename failure/);
    } finally {fault.mock.restore();}
    assert.deepEqual([read(json),read(md)],originals);
    assert.ok(!fs.existsSync(path.join(dir,'.project-status-apply.lock')));
    await run(dir,'apply',{check:fixed('archived')});
  }
});

test('forced termination preserves old evidence and a recovery manifest, not a publishable preview',async t=>{
  const dir=outputFixture(t), lock=path.join(dir,'.project-status-apply.lock');
  const json=path.join(dir,'PROJECT_STATUS.json'), md=path.join(dir,'STATUS_ARCHIVE.md');
  await run(dir,'apply',{check:fixed('active')});
  const original=[fs.readFileSync(json),fs.readFileSync(md)];
  const script=`
    const fs=require('node:fs'), rename=fs.renameSync;
    fs.renameSync=(a,b)=>{ rename(a,b); if (a.endsWith('PROJECT_STATUS.json.new')) process.kill(process.pid,'SIGKILL'); };
    require(${JSON.stringify(require.resolve('../src/archive-projects'))}).run(process.cwd(),'apply',
      {check: async()=>({source:'github',status:'archived',projectId:'42'})}).catch(()=>process.exitCode=1);
  `;
  const child=require('node:child_process').spawnSync(process.execPath,['-e',script],{cwd:dir});
  assert.ifError(child.error);
  if (process.platform === 'win32') assert.ok(child.signal==='SIGKILL' || (child.status !== null && child.status !== 0));
  else assert.equal(child.signal,'SIGKILL');
  // Assert the exact partial-write point before restoring anything. A generic
  // early process failure is not evidence that the two outputs ever diverged.
  assert.equal(JSON.parse(fs.readFileSync(json,'utf8')).projects['github:demo/example'].status,'archived');
  assert.deepEqual(fs.readFileSync(md), original[1]);
  const manifest=JSON.parse(fs.readFileSync(path.join(lock,'recovery.json')));
  assert.deepEqual(manifest,{'PROJECT_STATUS.json':true,'STATUS_ARCHIVE.md':true});
  await assert.rejects(()=>run(dir,'preview',{check:fixed('active')}),/--apply/);
  for(const name of Object.keys(manifest)) fs.copyFileSync(path.join(lock,name+'.old'),path.join(dir,name));
  assert.deepEqual([fs.readFileSync(json),fs.readFileSync(md)],original);
  fs.rmSync(lock,{recursive:true});
  assert.deepEqual((await run(dir,'apply',{check:fixed('active')})).changed,[]);
});

test('preview/check read both baseline files under one lock but do not block writers during the scan',async t=>{
  const {acquireStatusLock} = require('../src/archive-projects');
  const dir=outputFixture(t);
  await run(dir,'apply',{check:fixed('active')});
  for (const mode of ['preview','check']) {
    const reads = [], read=fs.readFileSync;
    const f=t.mock.method(fs,'readFileSync',(file,...args)=>{
      if (file===path.join(dir,'PROJECT_STATUS.json') || file===path.join(dir,'STATUS_ARCHIVE.md')) {
        reads.push(path.basename(file));
        assert.throws(()=>acquireStatusLock(dir),/已有或中断/);
      }
      return read(file,...args);
    });
    try {
      const result=await run(dir,mode,{check:async()=>{
        assert.deepEqual(reads,['PROJECT_STATUS.json','STATUS_ARCHIVE.md']);
        acquireStatusLock(dir).release(); // metadata checks run outside the reader lock
        return active;
      }});
      assert.deepEqual(result.changed,[]);
    } finally {f.mock.restore();}
  }
});

test('reserve a short cleanup path before any replacement; failure leaves outputs unchanged',async t=>{
  const dir=outputFixture(t);
  await run(dir,'apply',{check:fixed('active')});
  const files = ['PROJECT_STATUS.json','STATUS_ARCHIVE.md'];
  const read = () => files.map(name=>fs.readFileSync(path.join(dir,name)));
  const before = read(), fail=t.mock.method(fs,'mkdtempSync',()=>{throw Object.assign(new Error('cleanup path too long'),{code:'ENAMETOOLONG'});});
  try {
    await assert.rejects(()=>run(dir,'apply',{check:async()=>assert.fail('scan must not start')}),{code:'ENAMETOOLONG'});
    assert.deepEqual(read(),before);
    assert.deepEqual(fs.readdirSync(dir).sort(),[...files,'RAW_DATA'].sort());
  } finally {fail.mock.restore();}
  const rename=fs.renameSync; let releases=0;
  t.mock.method(fs,'renameSync',(from,to)=>{
    if (path.basename(from)==='.project-status-apply.lock') {
      assert.ok(Buffer.byteLength(to)<=Buffer.byteLength(from));
      assert.ok(fs.statSync(path.dirname(to)).isDirectory());
      assert.ok(!fs.existsSync(to));
      releases++;
    }
    return rename(from,to);
  });
  await run(dir,'apply',{check:fixed('archived')});
  assert.equal(releases,1);
});

test('lock cleanup failure preserves the original error and leaves recovery data in place',async t=>{
  const dir=outputFixture(t), lock=path.join(dir,'.project-status-apply.lock');
  fs.writeFileSync(path.join(dir,'RAW_DATA','demo.yml'),'- malformed\n');
  const rename=fs.renameSync;
  t.mock.method(fs,'renameSync',(from,to)=>{
    if (from===lock) throw new Error('simulated lock cleanup failure');
    return rename(from,to);
  });
  await assert.rejects(()=>run(dir,'apply',{check:fixed('active')}),err=>{
    assert.match(err.message,/无效项目/);
    assert.match(err.message,/状态锁未能释放/);
    assert.match(err.cause.message,/无效项目/);
    return true;
  });
  assert.ok(fs.existsSync(lock));
  assert.ok(fs.existsSync(path.join(lock,'owner.json')));
});

test('a successful write is still visible when only lock cleanup fails',async t=>{
  const dir=outputFixture(t), lock=path.join(dir,'.project-status-apply.lock');
  const rename=fs.renameSync;
  t.mock.method(fs,'renameSync',(from,to)=>{
    if (from===lock) throw new Error('simulated lock cleanup failure');
    return rename(from,to);
  });
  await assert.rejects(()=>run(dir,'apply',{check:fixed('archived')}),/状态锁未能释放/);
  assert.match(fs.readFileSync(path.join(dir,'PROJECT_STATUS.json'),'utf8'),/"status": "archived"/);
  assert.ok(fs.existsSync(path.join(lock,'recovery.json')));
});
