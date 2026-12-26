# 贡献说明

提 PR 前先对一下这几条：

- 项目没收过，不和现有条目重复；
- 项目有能看的说明文档；
- 一个 PR 只加一个项目；
- PR 标题写 `添加项目：项目名` 或 `修复项目：项目名`；
- 描述一句话说清干什么的，别写长。

## 怎么加

每个项目一个目录。复制模板目录，改名，填内容：

```text
projects/<slug>/
  project.json   # 项目元数据
  assets/        # 图标、截图放这里（没有就保留 .gitkeep）
```

- `<slug>` 全局唯一、全小写连字符：GitHub 项目用 `owner-repo`（如 `mengdehong-giligili`），GreasyFork 脚本用 `greasyfork-<脚本ID>`；与 `project.json` 里的 `slug` 字段一致。项目日后改名/迁移不改 slug。
- `project.json` 字段见 [`schema/project.schema.json`](schema/project.schema.json)，示例：

```json
{
  "$schema": "../../schema/project.schema.json",
  "slug": "owner-repo",
  "name": "项目名",
  "link": "owner/repo",
  "from": "github",
  "description": "一句话说清这个项目是什么、解决什么问题",
  "category": "other",
  "icons": ["ts"],
  "tags": [],
  "status": "active",
  "addedAt": "2026-01-01",
  "updatedAt": null,
  "assets": {
    "icon": null,
    "screenshots": []
  }
}
```

- `link`：`from` 为 `github` 时填 `owner/repo`；为 `greasyfork` 时填脚本数字 ID。
- `category`：`projects/categories.json` 里定义的分类 id 之一。
- `icons`：语言/平台徽标键，可选 `py`、`node`、`ts`、`js`、`jar`、`springboot`、`c#`、`c`、`c++`、`php`、`rust`、`dart`、`shell`、`kotlin`、`vue`、`svelte`、`swift`、`flutter`、`go`、`exe`（Windows 可执行）、`cli`、`docker`、`web`、`android`、`linux`、`mac`、`ios`。
- `assets.icon` / `assets.screenshots` 填 `assets/` 下的文件名；详情页 OG 图优先用图标/首张截图。
- 超过 90 天没更新的项目会先在清单里藏起来，恢复更新后自动回来；`staleExempt` 是维护者用的豁免字段，投稿时别填。
- 提交前本地校验：`node src/validate-projects.js`；本地预览站点：`npm ci` 后 `npm run dev`；构建静态站：`npm run build-site`（产物在 `out/`）。

## 发版

不用投稿人操心：PR 合并后自动发版（`.github/workflows/release.yml`）。

- 新增收录升 minor（如 v1.1.0 → v1.2.0）；隐藏/恢复显示、删除、迁移、改名升 patch（如 v1.2.0 → v1.2.1）；
- 每版 changelog 对比上一版 tag 自动生成，逐条列明新增/新隐藏/恢复显示/删除/迁移的项目；
- enrich 周更只刷新详情数据、没有隐藏翻转时不发版，避免刷版；纯时间流逝跨过 90 天新隐藏的项目，由每周二定时发版抓取；
- 维护者也可手动触发 Release workflow，指定 bump 或 force 强发一版。

就这些，谢谢。
