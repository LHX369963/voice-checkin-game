<!-- AI-created: company=OpenAI; model=GPT-6; agent=Codex; date=2026-10-04 -->

# AGENTS.md

本文件适用于本仓库及其所有子目录。

## AI 创建文件的署名规则

- 对所有由 AI 创建且支持注释的文件，必须在文件开头附近添加创建来源注释，包括 AI 公司、AI 模型及版本、创建日期。
- 统一记录格式为 `AI-created: company=<公司>; model=<模型及版本>; agent=<工具或代理名称>; date=<YYYY-MM-DD>`。其中 `agent` 为可选补充，不能替代模型及版本。
- 使用创建该文件时实际运行的 AI 公司和模型版本。不能照抄其他文件的身份信息；如果具体版本无法确认，应明确写为 `unknown`，不得猜测。
- 日期使用文件实际创建当天的本地日期。后续修改应保留原始创建者、模型版本和创建日期，不得用修改日期覆盖创建日期。
- 对已知由 AI 创建但尚无署名的文件，应补齐注释。仅修改人类创建的文件时，不得将整个文件标记为 AI 创建。

## 注释语法与放置位置

- 使用该文件格式支持的合法注释语法；Markdown、HTML 和 XML 使用 `<!-- ... -->`，Git 忽略文件、Shell、Python 和 YAML 使用 `# ...`，JavaScript、TypeScript 等使用 `// ...` 或 `/* ... */`。
- 示例中的身份仅用于展示格式，实际创建文件时必须替换为当时真实的身份和日期：

  ```text
  # AI-created: company=OpenAI; model=GPT-6; agent=Codex; date=2026-10-04
  <!-- AI-created: company=OpenAI; model=GPT-6; agent=Codex; date=2026-10-04 -->
  // AI-created: company=OpenAI; model=GPT-6; agent=Codex; date=2026-10-04
  ```

- 保留必须位于文件开头的结构，例如 shebang、编码声明、XML 声明和 Markdown front matter；将署名放在不影响语法和解析的最近位置。
- 严格 JSON、二进制文件等不支持注释的格式无需添加，不得为署名破坏文件格式。自动生成文件如支持注释，优先通过生成器或模板保留署名。
