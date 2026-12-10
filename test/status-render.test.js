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
  fs.unlinkSync(path.join(dir, 'PROJECT_STATUS.json'));
  const before = fs.readFileSync(path.join(dir, 'README.md'), 'utf8');
  const lock = path.join(dir, '.project-status-apply.lock');
  fs.mkdirSync(lock);
  assert.throws(() => execFileSync(process.execPath, [cli], { cwd: dir, stdio: 'pipe' }), /归档更新尚未完成/u);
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
