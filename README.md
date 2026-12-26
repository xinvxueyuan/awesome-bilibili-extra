# Awesome Bilibili Extra

[![Awesome](https://awesome.re/badge.svg)](https://github.com/degen-era/awesome-bilibili-extra)
[![项目状态巡检](https://github.com/degen-era/awesome-bilibili-extra/actions/workflows/project-status.yml/badge.svg)](https://github.com/degen-era/awesome-bilibili-extra/actions/workflows/project-status.yml)
[![License: Unlicense](https://img.shields.io/badge/license-Unlicense-blue.svg)](LICENSE)
[![在线清单](https://img.shields.io/badge/在线清单-bilibili.devs.dev-fb7299.svg)](https://bilibili.devs.dev/)
[![最新版本](https://img.shields.io/github/v/release/degen-era/awesome-bilibili-extra)](https://github.com/degen-era/awesome-bilibili-extra/releases)

B 站的浏览器扩展、油猴脚本和第三方客户端，收在这里。去广告、下载视频、刷直播、换个客户端看，按用途翻就行。

Browser extensions, userscripts and third-party clients for Bilibili, grouped by what they do.

![Awesome Bilibili Extra 介绍动画：按用途分类、每个项目有详情页、定期巡检下架死链，站点 bilibili.devs.dev](assets/promo.gif)

## 看清单

**<https://bilibili.devs.dev/>**

项目只列在站点上，README 里不放。在站点上可以：

- 按用途分类翻，也可以直接搜；
- 点进详情页看介绍和截图，再决定装不装；
- 只看到还在维护的项目——超过 90 天没更新的会先藏起来，恢复更新后自动回来。

## 什么项目能收

- 跟 B 站有关：扩展、脚本、客户端、下载和直播工具、开发库都行；
- 还在维护：没归档、没停更，说明文档能看；
- 开源，有明确的许可证；
- 没收过。描述一句话说清是干什么的。

## 怎么维护

- 定期把全部条目查一遍：删库、归档的直接删，不留历史；改名、迁移的改链接和名称；
- 上游超过 90 天没更新的先在清单里藏起来（详情页还在，会标注），恢复更新后自动回来；
- 新项目核验过再合并，合并后站点自动更新；
- 列表变更走 [GitHub Release](https://github.com/degen-era/awesome-bilibili-extra/releases) 发版：新增收录升 minor，隐藏/恢复显示、删除、迁移升 patch，每版 changelog 逐条列明变了哪些项目。纯时间流逝新隐藏的项目由每周二的定时发版抓取。

## 数据怎么放

每个项目一个目录，元数据和图片都放在里面：

```text
projects/
  categories.json          # 分类定义（id / 名称 / 顺序）
  <slug>/
    project.json           # 项目元数据（见 schema/project.schema.json）
    assets/                # 图标、截图等资产（.gitkeep 占位）
schema/
  project.schema.json      # project.json 的 JSON Schema
app/                       # Next.js 静态导出站点（列表页 + 详情页，构建期读 projects/）
components/                # 站点组件（Astryx 设计系统）
lib/projects.ts            # 构建期数据层（90 天下架判定等）
src/
  validate-projects.js     # 数据校验（CI 运行）
assets/
  og.png                   # 仓库社交预览图
  promo.gif                # README 介绍动画
```

`slug` 全局唯一，和目录名一致。项目改名或换仓库时只改 `project.json` 里的 `link`/`name`，slug 不动，详情页链接就不会变。

这份 README 和 `README_RAW.md` 保持一致，改的时候两边一起改。

## 想加一个项目

看[贡献指南](CONTRIBUTING.md)。简单说：在 `projects/` 下新建 `<slug>/` 目录，照着 `projects/_template/` 填 `project.json`，PR 标题写 `添加项目：项目名`。

## 许可证

清单本身用 [Unlicense](LICENSE)；收录的项目各用各的许可证。

## 致谢

这个仓库源自 [HCLonely/awesome-bilibili-extra](https://github.com/HCLonely/awesome-bilibili-extra)。谢谢原作者，也谢谢提交过项目的人。
