const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { test } = require('node:test');

const workspace = path.join(__dirname, '..');
const cli = path.join(workspace, 'src/sort-format.js');

test('README securely renders the canonical YAML without requiring a status scan', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bili-render-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'RAW_DATA'));
  fs.writeFileSync(path.join(dir, 'README_RAW.md'), '# List\n{{ PROJECT_STATUS_ARCHIVE }}\n{{ RAW_DATA/test.yml }}\n');
  const raw = '- name: Project\n  link: owner/repo\n  from: github\n  description: example $& $$\n  icon: ""\n';
  fs.writeFileSync(path.join(dir, 'RAW_DATA/test.yml'), raw);
  execFileSync(process.execPath, [cli], { cwd: dir });
  assert.match(fs.readFileSync(path.join(dir, 'README.md'), 'utf8'), /\[Project\]\(https:\/\/github\.com\/owner\/repo\)/);
  assert.ok(fs.readFileSync(path.join(dir, 'README.md'), 'utf8').includes('example $& $$'));
  assert.equal(fs.readFileSync(path.join(dir, 'RAW_DATA/test.yml'), 'utf8'), raw);

  fs.writeFileSync(path.join(dir, 'PROJECT_STATUS.json'), JSON.stringify({ version: 2, projects: {} }));
  assert.throws(() => execFileSync(process.execPath, [cli], { cwd: dir, stdio: 'pipe' }));
  const previousReadme = fs.readFileSync(path.join(dir, 'README.md'), 'utf8');
  for (const record of [{status:'archvied'}, {status:'unknown', lastConfirmedArchive:'archvied'}]) {
    fs.writeFileSync(path.join(dir,'PROJECT_STATUS.json'), JSON.stringify({version:1,projects:{'github:owner/repo':record}}));
    assert.throws(() => execFileSync(process.execPath, [cli], { cwd:dir, stdio:'pipe' }), /状态记录格式无效/u);
    assert.equal(fs.readFileSync(path.join(dir,'README.md'),'utf8'),previousReadme);
  }
  fs.unlinkSync(path.join(dir, 'PROJECT_STATUS.json'));
  const before = fs.readFileSync(path.join(dir, 'README.md'), 'utf8');
  const lock = path.join(dir, '.project-status-apply.lock');
  fs.mkdirSync(lock);
  assert.throws(() => execFileSync(process.execPath, [cli], { cwd: dir, stdio: 'pipe' }), /已有或中断的归档操作/u);
  assert.equal(fs.readFileSync(path.join(dir, 'README.md'), 'utf8'), before);
  fs.rmdirSync(lock);
  fs.writeFileSync(path.join(dir, 'RAW_DATA/test.yml'), 'not-a-sequence: true\n');
  assert.throws(() => execFileSync(process.execPath, [cli], { cwd: dir, stdio: 'pipe' }));
  assert.equal(fs.readFileSync(path.join(dir, 'README.md'), 'utf8'), before);
});

test('README hides only confirmed archive records and preserves the source', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bili-archive-render-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'RAW_DATA'));
  const src = path.join(dir, 'RAW_DATA/test.yml');
  const raw = ['retired', 'unavailable', 'migrated'].map(name =>
    `- name: ${name}\n  from: github\n  link: owner/${name}\n  description: example\n  icon: ""\n`).join('');
  fs.writeFileSync(src, raw);
  fs.writeFileSync(path.join(dir, 'README_RAW.md'), '# List\n{{ PROJECT_STATUS_ARCHIVE }}\n{{ RAW_DATA/test.yml }}\n');
  fs.writeFileSync(path.join(dir, 'PROJECT_STATUS.json'), JSON.stringify({ version: 1, projects: {
    'github:owner/retired': { status: 'archived' },
    'github:owner/unavailable': { status: 'not_found', httpStatus: 404 },
    'github:owner/migrated': { status: 'moved' }
  } }));
  execFileSync(process.execPath, [cli], { cwd: dir });
  const output = fs.readFileSync(path.join(dir, 'README.md'), 'utf8');
  assert.match(output, /STATUS_ARCHIVE\.md/);
  assert.doesNotMatch(output, /owner\/retired/);
  assert.match(output, /owner\/unavailable/);
  assert.match(output, /owner\/migrated/);
  assert.equal(fs.readFileSync(src, 'utf8'), raw);
});

test('the renderer owns the snapshot lock from the status read through README installation', t => {
  const {renderReadme} = require(cli), {acquireStatusLock} = require('../src/archive-projects');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'bili-render-lock-'));
  t.after(() => fs.rmSync(dir,{recursive:true,force:true}));
  const stateFile = path.join(dir,'PROJECT_STATUS.json'), readme = path.join(dir,'README.md');
  fs.writeFileSync(path.join(dir,'README_RAW.md'),'# Catalogue\n{{ PROJECT_STATUS_ARCHIVE }}\n');
  fs.writeFileSync(stateFile,JSON.stringify({version:1,projects:{}}));
  const read = fs.readFileSync, rename = fs.renameSync, stages = [];
  t.mock.method(fs,'readFileSync', (file,...args) => {
    if (file === stateFile) {
      stages.push('read');
      assert.throws(() => acquireStatusLock(dir),/已有或中断/);
    }
    return read(file,...args);
  });
  t.mock.method(fs,'renameSync',(from,to) => {
    if (to === readme) {
      stages.push('install');
      assert.throws(() => acquireStatusLock(dir),/已有或中断/);
    }
    return rename(from,to);
  });
  renderReadme(dir);
  assert.deepEqual(stages,['read','install']);
  acquireStatusLock(dir).release();
});

test('a non-regular status output is rejected before the existing README is replaced', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'bili-render-nonregular-'));
  t.after(() => fs.rmSync(dir,{recursive:true,force:true}));
  fs.writeFileSync(path.join(dir,'README_RAW.md'),'# Catalogue\n');
  fs.writeFileSync(path.join(dir,'README.md'),'previous\n');
  fs.mkdirSync(path.join(dir,'PROJECT_STATUS.json'));
  assert.throws(() => execFileSync(process.execPath,[cli],{cwd:dir,stdio:'pipe'}),/非普通状态文件/u);
  assert.equal(fs.readFileSync(path.join(dir,'README.md'),'utf8'),'previous\n');
});

test('a dangling PROJECT_STATUS.json symlink cannot fall back to an empty state', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'bili-render-dangling-'));
  t.after(() => fs.rmSync(dir,{recursive:true,force:true}));
  fs.writeFileSync(path.join(dir,'README_RAW.md'),'# Catalogue\n{{ PROJECT_STATUS_ARCHIVE }}\n');
  fs.writeFileSync(path.join(dir,'README.md'),'previous\n');
  try { fs.symlinkSync('missing-status.json',path.join(dir,'PROJECT_STATUS.json')); }
  catch (err) {
    t.skip('symlinks unavailable: '+err.code);
    return;
  }
  assert.throws(() => execFileSync(process.execPath,[cli],{cwd:dir,stdio:'pipe'}),/非普通状态文件/u);
  assert.equal(fs.readFileSync(path.join(dir,'README.md'),'utf8'),'previous\n');
});

test('README rendering keeps the original failure when lock cleanup also fails', t => {
  const {renderReadme} = require(cli);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'bili-render-release-'));
  t.after(() => fs.rmSync(dir,{recursive:true,force:true}));
  fs.writeFileSync(path.join(dir,'README_RAW.md'),'# Catalogue\n');
  fs.writeFileSync(path.join(dir,'PROJECT_STATUS.json'),JSON.stringify({version:2,projects:{}}));
  const lock = path.join(dir,'.project-status-apply.lock'), rename = fs.renameSync;
  t.mock.method(fs,'renameSync',(from,to)=>{
    if (from === lock) throw new Error('simulated lock cleanup failure');
    return rename(from,to);
  });
  assert.throws(() => renderReadme(dir),err=>{
    assert.match(err.message,/无法识别状态文件/);
    assert.match(err.message,/状态锁未能释放/);
    assert.match(err.cause.message,/无法识别状态文件/);
    return true;
  });
  assert.ok(fs.existsSync(lock));
});
