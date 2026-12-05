<!-- AI-created: company=OpenAI; model=GPT-6; agent=Codex; date=2026-10-04 -->

# 声控打卡游戏 · Voice Check-in Game

基于地图、地理位置和语音识别的多用户打卡游戏，对应课程题目 2「声控打卡游戏」。

## 题目要求

开发一个多用户的基于地图功能的游戏软件。用户到达指定地点后，说出一句指定的“咒语”，即可打卡成功。每个用户可以给他人设置打卡任务，也可以在地图上查看每个地点打卡成功的用户信息。

## 项目进度看板

[公开看板](https://progress.aihelpme.dev) · [看板说明与访问边界](dashboard/README.md)

## 成果展示

[访问网页版](https://direct-v2.haarry.top:28443)，支持手机、平板和电脑浏览器。

## 文件目录

```text
voice-checkin-game/
├── web/                      # 网页前端
│   ├── index.html            # 页面入口
│   ├── app.js                # 页面交互
│   ├── styles.css            # 页面样式
│   └── pinyin-pro.js         # 拼音排序库
├── server/                   # 后端与语音服务
│   ├── web_runtime.py        # 网页服务入口
│   ├── game.py               # 业务接口
│   ├── speech.py             # 语音识别与咒语核验
│   ├── storage.py            # 数据存储与迁移
│   ├── task_policy.py        # 任务规则
│   ├── task_management.py    # 任务管理
│   ├── assignments.py        # 定向任务邀请
│   ├── friendships.py        # 好友关系
│   ├── checkins.py           # 打卡记录
│   ├── test_*.py             # 后端测试
│   └── requirements.txt      # Python 依赖
├── code/
│   └── assets/               # 网页共用图标资源
├── dashboard/                # 项目进度看板
├── design/                   # 设计资源
├── docs/                     # 项目文档与课程资料
├── scripts/                  # 服务管理与联调脚本
├── AGENTS.md                 # 协作与 AI 署名规则
└── README.md                 # 项目说明
```

## 代码说明

网页前端使用 HTML、CSS 和 JavaScript，后端使用 Python 与 FastAPI，数据存储采用 SQLite。语音服务通过 Whisper 进行转写，并结合 Qwen 核验打卡咒语。地图功能使用高德地图，拼音排序使用 pinyin-pro。代码通过 Git 管理，版本记录见[提交历史](https://github.com/LHX369963/voice-checkin-game/commits/main/)。AI 辅助编写的文件保留来源注释，第三方代码保留来源及许可证说明。
