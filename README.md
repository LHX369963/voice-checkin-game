<!-- AI-created: company=OpenAI; model=GPT-6; agent=Codex; date=2026-10-04 -->

# 声控打卡游戏 · Voice Check-in Game

基于地图定位与语音识别的多用户打卡游戏，对应课程题目 2「声控打卡游戏」。

## 题目要求

开发一个多用户的基于地图功能的游戏软件。用户到达指定地点后，说出一句指定的“咒语”，即可打卡成功。每个用户可以给他人设置打卡任务，也可以在地图上查看每个地点打卡成功的用户信息。

## 在线访问

- **网页版应用**：[https://direct-v2.haarry.top:28443](https://direct-v2.haarry.top:28443)（适配手机、平板与桌面浏览器，支持自动游客登录与账号密码登录）
- **进度与可用性看板**：[https://progress.aihelpme.dev](https://progress.aihelpme.dev) · [看板说明](dashboard/README.md)

## 核心功能

- **地图探索与任务展示**：基于高德地图展示附近公开与受邀打卡任务，支持列表与地图双视图切换，点击标记查看任务详情及已打卡用户记录。
- **地理围栏与语音咒语打卡**：校验用户实时位置与定位精度，到达目标范围内后录制语音；服务端通过本地 Whisper 转写语音，并在拼音匹配未直接命中时调用 Qwen 模型复核同音与近音咒语。
- **任务发布与定向邀请**：支持自定义地点、范围、咒语、允许重复打卡、人数上限以及公开或指定好友可见；任务发布者与管理员可编辑、关闭或删除任务。
- **好友互动与消息通知**：支持搜索添加好友、好友申请审批、定向任务邀请、消息通知提醒以及打卡排行榜。
- **多端与账号体验**：桌面横屏下任务详情页采用双栏布局；登录、注册与改密表单兼容主流浏览器密码管理器自动填充；支持设备免注册体验及管理员自定义昵称颜色、查看用户反馈与删除记录。
- **服务状态监控**：看板基于 Cloudflare Workers + D1 定时监测服务可用性，展示 90 天运行状态与可靠性指标，并在服务中断与恢复时通过邮件告警。

## 技术栈

| 模块 | 技术选型 | 说明 |
| --- | --- | --- |
| 网页前端 | HTML / CSS / 原生 JavaScript | 单页路由架构，接入高德地图 JS API 与 `pinyin-pro` 拼音排序 |
| 业务后端 | Python / FastAPI / Uvicorn | 提供任务、打卡、好友、通知、排行与账号鉴权接口 |
| 数据存储 | SQLite（WAL 模式） | 轻量持久化存储，支持启动自动迁移 |
| 语音与咒语核验 | `openai/whisper-small` + `Qwen/Qwen2.5-3B-Instruct` | 本地 GPU 推理，支持 `ffmpeg` 直接解码浏览器 WebM/Opus 音频 |
| 进度与监控看板 | Cloudflare Workers / D1 / Email Routing | 同步仓库进度、定时健康检查与状态变更邮件通知 |

## 目录结构

```text
voice-checkin-game/
├── web/                      # 网页前端
│   ├── index.html            # 页面入口
│   ├── app.js                # 路由、地图、录音与业务交互
│   ├── styles.css            # 响应式样式（含桌面双栏布局）
│   └── pinyin-pro.js         # 汉字拼音排序库
├── server/                   # 后端接口与语音服务
│   ├── web_runtime.py        # 网页版与账号体系适配入口
│   ├── game.py               # 核心业务接口（任务、打卡、好友、通知等）
│   ├── speech.py             # 本地 Whisper 转写与 Qwen 咒语判定服务
│   ├── speech_client.py      # 语音服务调用客户端
│   ├── storage.py            # SQLite 表结构初始化与迁移
│   ├── task_policy.py        # 任务可见性与打卡规则校验
│   ├── task_management.py    # 任务编辑、关闭与删除逻辑
│   ├── assignments.py        # 定向任务邀请
│   ├── friendships.py        # 好友关系管理
│   ├── checkins.py           # 打卡幂等与记录写入
│   ├── rankings.py           # 打卡排行榜统计
│   ├── records.py            # 打卡记录查询
│   ├── audio.py              # 音频解码与格式校验
│   ├── test_*.py             # 单元测试、并发测试与集成测试
│   └── requirements.txt      # Python 依赖清单
├── code/
│   └── assets/               # 前端图标资源
├── dashboard/                # Cloudflare Workers 进度与服务状态看板
│   ├── worker.js             # API、定时检查与邮件告警逻辑
│   ├── public/               # 看板静态页面
│   ├── schema.sql            # D1 数据库表结构
│   ├── wrangler.jsonc        # Workers 部署与定时触发配置
│   └── README.md             # 看板部署与配置说明
├── docs/                     # 课程文档、需求与设计说明、部署指南
├── scripts/                  # 服务启停与联调脚本
├── design/                   # 设计资源
├── AGENTS.md                 # 仓库协作与 AI 署名规范
└── README.md                 # 项目说明
```

## 本地开发与测试

### 1. 安装后端依赖

```bash
pip install -r server/requirements.txt
```

音频解码依赖系统安装 `ffmpeg`。

### 2. 运行后端测试

```bash
python3 -m unittest discover -s server -p "test_*.py"
```

### 3. 本地启动业务服务

```bash
cd server
uvicorn game:app --host 127.0.0.1 --port 18184
```

语音推理服务单独启动（默认监听 `18181` 或通过环境变量 `SPEECH_SERVICE_URL` 指定地址）：

```bash
cd server
uvicorn speech:app --host 127.0.0.1 --port 18181
```

完整生产部署步骤见 [docs/部署说明.md](docs/部署说明.md)。

## 文档与协作说明

- 架构与部署文档：[docs/声控打卡V2技术设计.md](docs/声控打卡V2技术设计.md)、[docs/部署说明.md](docs/部署说明.md)
- 看板说明：[dashboard/README.md](dashboard/README.md)
- 提交记录：[GitHub Commits](https://github.com/LHX369963/voice-checkin-game/commits/main/)
- 协作与来源标注：仓库内由 AI 辅助创建的文件在文件头部保留来源注释，第三方代码保留原有来源与许可证说明，详见 [AGENTS.md](AGENTS.md)。
