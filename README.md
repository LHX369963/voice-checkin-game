<!-- AI-created: company=OpenAI; model=GPT-6; agent=Codex; date=2026-10-04 -->

# 声控打卡游戏 · Voice Check-in Game

基于地图、地理位置和语音识别的多用户打卡游戏，对应课程题目 2「声控打卡游戏」。

## 题目要求

开发一个多用户的基于地图功能的游戏软件。用户到达指定地点后，说出一句指定的“咒语”，即可打卡成功。每个用户可以给他人设置打卡任务，也可以在地图上查看每个地点打卡成功的用户信息。

## 项目进度看板

[公开看板](https://progress.aihelpme.dev) · [看板说明与访问边界](dashboard/README.md)

## 文档 PDF 编译

排版配置和过滤器统一保存在 [`docs/pandoc/`](docs/pandoc/)。需要安装 Pandoc、Tectonic 及配置中指定的字体；当前使用 macOS 的宋体、冬青黑体和 Menlo，跨设备复用时需要提供相同字体。

在仓库根目录运行：

```bash
pandoc --defaults=docs/pandoc/pandoc.yaml
```

命令按配置顺序合并六份文档，将仓库根目录的 `AGENTS.md` 纳入附录 A，覆盖生成 `output/pdf/项目开发计划.pdf`，保持 Markdown 源文件不变。生成的 PDF 已由 `.gitignore` 排除。

正文采用小四（12 pt），中文和等宽字体保持原始字号，首行缩进两个汉字；线性流程使用 Mermaid 编写，节点标签使用 `<br/>` 换行，PDF 过滤器将其渲染为统一字号、边框和箭头的矢量框图，每行排列三个节点。附录与第五部分的链接由同一编译流程生成，更新 `AGENTS.md` 后重新编译即可同步。

后续调整输入文档、标题或输出路径时，修改 `pandoc.yaml` 中的 `input-files`、`metadata` 或 `output-file`；字体、目录、表格和页眉样式由同一配置统一管理。
