# 项目状态检查与归档

清单以 `RAW_DATA/` 为准。归档只移出生成的 README 推荐表，并在
`STATUS_ARCHIVE.md` 保留原条目和来源；不会删除 YAML，也不会修改任何被收录的项目。

- **已归档 / 已停用 / 作者声明结束维护**：官方项目记录明确标记或有逐条核验的作者声明后，才从推荐表移入归档。
- **地址已迁移**：单独记录官方新地址；不从推荐表移除，也不自动改写源地址。
- **待复核**：找不到公开记录、权限限制、限流或网络异常不等于停更，不会触发移出。
  暂时无法核实时保留上次确认的归档状态和迁移地址；新一轮确认同一项目
  恢复正常时，再恢复主表中的展示。

检查只涉及 GitHub 和 Greasy Fork 的官方项目元数据。不安装、不运行项目，
也不把仓库可访问或长期未更新视为功能可用或已停更。

GitHub Actions 每周日北京时间 09:23 排程检查。也可在 Actions 中手动运行
**Classify and archive list entries**；默认只预览，运行完成后可从 Actions 下载
`project-status-preview`，查看拟生成的推荐清单、状态 JSON 和归档。预览不推送分支。
勾选 `publish` 才会从 `main` 读取源数据并发布到专用分支
`automation/project-status`。该分支的
[推荐清单](https://github.com/xinvxueyuan/awesome-bilibili-extra/blob/automation/project-status/README.md)
和[归档](https://github.com/xinvxueyuan/awesome-bilibili-extra/blob/automation/project-status/STATUS_ARCHIVE.md)
是随每轮更新的版本，主分支只保留原始清单入口。
提交基于当前 `main` 快照加三个生成文件：`PROJECT_STATUS.json`、`STATUS_ARCHIVE.md`
和 `README.md`。三个文件随同一 Git 提交发布。不写入 `main`，不强推；如果远端
`main` 在扫描期间有更新，或专用分支丢失、快照历史不符合预期，则停止，保留线上快照。

本地 `node src/archive-projects.js --apply` 会锁住当前工作目录中的状态输出。
若进程被强制中断后留下 `.project-status-apply.lock/`，先通过 `owner.json`
确认原进程已退出，再按 `recovery.json` 恢复：值为 `true` 的文件从锁目录内的
同名 `.old` 备份复制回原位；值为 `false` 的文件原本不存在，需删除该输出。
若没有恢复清单，输出尚未改动。恢复后移除锁目录，再重新运行。
