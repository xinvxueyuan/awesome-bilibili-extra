const fs = require('fs');
const path = require('path');
const pangu = require('pangu');
const { parse } = require('yaml');
const { addIcon } = require('./addIcon');
const { sourceKey, isArchived, acquireStatusLock, releaseStatusLock, validateState } = require('./archive-projects');

const snapshotBase = 'https://github.com/xinvxueyuan/awesome-bilibili-extra/blob/automation/project-status';

function addStar(from, link) {
  if (from === 'github') {
    return `![Star](https://img.shields.io/github/stars/${link}?&label=)`;
  }
  if (from === 'greasyfork') {
    return `![总安装量](https://img.shields.io/badge/dynamic/regex?url=https%3A%2F%2Fgreasyfork.org%2Fen%2Fscripts%2F${link}&search=%3Cdd%20class%3D%22script-show-total-installs%22%3E%3Cspan%3E(.%2B%3F)%3C%2Fspan%3E%3C%2Fdd%3E&replace=%241&style=social&logo=greasyfork&label=%20)`;
  }
  return '';
}

function addLastCommit(from, link) {
  if (from === 'github') {
    return `![最近更新](https://img.shields.io/github/last-commit/${link}?label=)`;
  }
  if (from === 'greasyfork') {
    return `![最近更新](https://img.shields.io/badge/dynamic/regex?url=https%3A%2F%2Fgreasyfork.org%2Fen%2Fscripts%2F${link}&search=%3Cdd%20class%3D%22script-(list%7Cshow)-updated-date%22%3E%3Cspan%3E%3Crelative-time.*%3F%3E(.*%3F)%3C%2Frelative-time%3E%3C%2Fspan%3E%3C%2Fdd%3E&replace=%242&style=flat&label=)`;
  }
  return '';
}

function processDescription(text) {
  return `${pangu.spacing(text.replace(/[？！。，；?!,;]$/, '.')).replace(/\|/g, '&#124;')}${text.endsWith('.') ? '' : '.'}`
}

function processTemplate(template, status, hasStatus, root) {
  const regex = /\{\{\s*(RAW_DATA\/.*?\.yml)\s*\}\}/g;
  // A replacement function preserves literal dollar sequences in project text.
  const result = template.replace(regex, (_match, yamlPath) => {
    try {
      const filePath = path.join(root, yamlPath);
      const yamlContent = fs.readFileSync(filePath, 'utf8');
      const data = parse(yamlContent);
      return generateTable(data.filter(row => !isArchived(status.projects[sourceKey(row)])));
    } catch (err) {
      throw new Error(`无法渲染 ${yamlPath}，保留现有 README`, { cause: err });
    }
  });

  return result.replace('{{ PROJECT_STATUS_ARCHIVE }}', hasStatus
    ? '> 已确认归档、停用或迁移的项目与待复核条目见[项目状态与归档](STATUS_ARCHIVE.md)。'
    : `> 定期复核结果见[最新推荐清单](${snapshotBase}/README.md)与[项目状态与归档](${snapshotBase}/STATUS_ARCHIVE.md)。`);
}

function generateMarkdown(name, link, description, icons, stars, lastCommit) {
  return `| [${name}](${link}) | ${description} | ${icons} | ${stars} | ${lastCommit} |`;
}

function generateTable(info) {
  const fromLink = {
    github: 'https://github.com/',
    greasyfork: 'https://greasyfork.org/zh-CN/scripts/'
  }
  const tbody = info.map(({name, link, from, description, icon}) => {
    return generateMarkdown(name, `${fromLink[from] || ''}${link}`, processDescription(description), addStar(from, link), addLastCommit(from, link), addIcon(icon));
  }).sort().join('\n');
  return `| 项目名称&地址 | 项目描述 | Star/安装 | 最近更新 | 备注 |
|:--- |:--- |:--- |:--- |:--- |
${tbody}`;
}

function renderReadme(root) {
  const guard = acquireStatusLock(root);
  const target = path.join(root,'README.md');
  try {
    const template = fs.readFileSync(path.join(root,'README_RAW.md'),'utf8');
    const file = path.join(root,'PROJECT_STATUS.json');
    const statusStat = fs.lstatSync(file,{throwIfNoEntry:false});
    if (statusStat && !statusStat.isFile()) throw new Error('拒绝读取非普通状态文件：PROJECT_STATUS.json');
    const hasStatus = statusStat !== undefined;
    const status = hasStatus ? validateState(JSON.parse(fs.readFileSync(file,'utf8'))) : {version:1, projects:{}};
    const previous = fs.lstatSync(target,{throwIfNoEntry:false});
    const tmp = path.join(guard.lock,'README.md.new');
    fs.writeFileSync(tmp,processTemplate(template, status, hasStatus, root),{flag:'wx'});
    if (previous && previous.isFile()) fs.chmodSync(tmp, previous.mode & 0o777);
    fs.renameSync(tmp,target);
  } catch (e) { releaseStatusLock(guard,e); throw e; }
  releaseStatusLock(guard);
}

if (require.main === module) renderReadme(process.cwd());
module.exports = {renderReadme};

// todo: user.js
