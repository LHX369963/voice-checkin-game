<!-- AI-created: company=OpenAI; model=GPT-6; agent=Codex; date=2026-10-04 -->

# 声控打卡游戏 · Voice Check-in Game

基于地图、地理位置和语音识别的多用户打卡游戏，对应课程题目 2「声控打卡游戏」。

## 题目要求

开发一个多用户的基于地图功能的游戏软件。用户到达指定地点后，说出一句指定的“咒语”，即可打卡成功。每个用户可以给他人设置打卡任务，也可以在地图上查看每个地点打卡成功的用户信息。

## 公开看板与源码访问边界

项目看板位于 [progress.aihelpme.dev](https://progress.aihelpme.dev)，面向公开访客展示项目进展。GitHub 仓库保持 **private**，源码访问由 GitHub 的所有者和协作者权限控制。看板中的 GitHub 链接继续遵循私有仓库的访问权限。

看板运行在 Cloudflare Workers 上，通过定时任务同步仓库活动，将选定字段保存到 D1，并由公开接口 `/api/dashboard` 提供给页面。网页静态资源来自 `dashboard/public/`；游戏源码、Worker 后端代码、源文件内容和代码差异均排除在公开数据之外。

### GitHub App 与凭证

同步使用 GitHub App **AIHelpMe Progress**，安装范围限定为 `LHX369963/voice-checkin-game`，权限为 Contents、Issues、Pull requests 和 Metadata 的读取权限。

Contents 权限包含读取源码的能力；看板同步流程使用该权限读取提交记录。应用增加了本仓库的一条受控只读访问渠道，其凭证应按源码访问权限管理。

应用私钥保存在 Cloudflare Worker Secret `GITHUB_APP_CONFIG` 中。Worker 在后端生成临时安装访问令牌，再向 GitHub 请求数据。私钥和访问令牌均排除在公开接口、前端资源和 Git 跟踪文件之外。

### 公开的数据

公开范围同时适用于页面和 `/api/dashboard` 接口；页面展示的摘要可能少于接口返回的字段。

| 数据类型 | 公开字段 |
| --- | --- |
| 仓库信息 | 名称、完整名称、描述、默认分支、GitHub 链接 |
| 提交记录 | 提交消息首行、短 SHA、GitHub 用户名或“项目成员”、提交时间、链接 |
| 普通任务 Issue | 编号、标题、状态、更新时间、标签名称、链接 |
| Pull request | 编号、标题、状态（含已合并）、更新时间、链接 |
| 里程碑 | 标题、状态、未完成与已完成任务数量、链接 |
| 人工进度 | Issue 编号、标题、完整正文、发布者 GitHub 用户名、更新时间、链接 |
| 同步状态 | 数据同步时间 |

人工进度来自带 `progress` 标签、且发布者身份为仓库所有者、协作者或成员的 Issue。普通任务 Issue 和 Pull request 的正文排除在公开数据之外。

### 发布进度与维护要求

点击看板的“发布进度”可进入 GitHub Issue 表单，填写成果、计划及协作事项，并保留 `progress` 标签。符合上述身份要求的更新会在定时同步后公开展示；同步频率为每小时。

发布前应检查上述公开字段。源码片段、密码和 API 密钥应保留在受控位置，尤其应检查提交消息首行、任务与 PR 标题，以及人工进度的完整正文。

公开字段由 [dashboard/worker.js](dashboard/worker.js) 中的 `publicSnapshot()` 定义。扩展字段或调整发布规则时，应同步更新本说明并核对数据的公开范围。
