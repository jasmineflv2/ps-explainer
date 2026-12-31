# PS> PowerShell 指令通

一个**完全离线、双击即用**的单文件 HTML 工具，帮助你系统学习并快速看懂 AI 给出的 PowerShell 命令。

## 直接使用

1. 打开 [`dist/index.html`](dist/index.html)（下载到本地后直接双击，用 Chrome / Edge / Firefox 打开即可，不需要安装任何环境或联网）。
2. 或者在仓库设置中开启 **GitHub Pages**（将源设为 `dist` 或使用 GitHub Actions）即可在线访问。

## 功能亮点

- **整行拆解器**：粘贴任意 PowerShell 命令，自动按管道/语句分段，用颜色高亮各个部分并一一对应中文解释（鼠标悬停或点击双向联动）：
  - 别名自动还原（`ls`、`gci`、`%`、`?`、`irm`、`iex`、`curl`、`sc`、`where` 等，并标注 PowerShell 7 已移除的别名）
  - 参数识别（支持官方参数别名、`-r` 这类无歧义前缀缩写、`-Confirm:$false` 以及位置参数绑定）
  - 运算符与特殊写法（`-eq`、`-gt`、`-like`、`-match`、`-and`、`$_`、`$PSItem`、`$env:PATH`、`{}`、`@{}`、`$( )`、`2>&1` 等）
  - 常见外部程序识别（`git`、`winget`、`curl.exe`、`robocopy`、`reg`、`powershell -EncodedCommand` 等）
  - **三级风险预警**：只读安全（绿）/ 会修改系统或文件（黄）/ 高危不可逆（红），并针对 `Remove-Item -Recurse -Force`、`irm ... | iex`、`Set-ExecutionPolicy Bypass`、`robocopy /MIR`、`powershell -EncodedCommand` 等给出专门警示。
- **命令库**：收录 Windows PowerShell 5.1 全部内置模块命令 + 常见 PowerShell 7 新增命令 + 26 个常用 Windows 扩展模块命令（NetTCPIP、Storage、Appx、Defender、ScheduledTasks、PowerShellGet 等），共 **411 个命令**（其中 **135 个附带中文精讲**）。支持分类筛选、关键词/别名/参数搜索、版本差异标注。
- **双语对照**：每个已收录官方帮助的命令都提供「中文讲解」与「英文原文对照」两个标签页。
- **学习进度与备份**：收藏和“已学会”状态保存在浏览器 `localStorage`，提供 **导出 / 导入 JSON 备份** 与重置功能。
- **速查表**：别名对照表、运算符与特殊写法、常见外部程序速查、100 个 PowerShell 标准动词含义。
- **深色终端 / 浅色主题**：默认深色，可一键切换浅色。

## 自己补充或修改中文讲解

所有中文内容都存放在可读可改的 YAML 文件中：

| 文件 | 内容 |
| --- | --- |
| `data/zh/commands-*.yaml` | 常用命令的中文讲解（格式见 `data/zh/README.md`） |
| `data/zh/aliases.yaml` | Windows PowerShell 5.1 默认别名及说明 |
| `data/zh/syntax.yaml` | 运算符、重定向、自动变量、通用参数 |
| `data/zh/verbs.yaml` | PowerShell 标准动词含义 |
| `data/zh/external.yaml` | 常见外部程序说明 |
| `data/zh/danger.yaml` | 高危/警示识别规则 |

修改后运行以下命令重新打包生成 `dist/index.html`（需要 Python 3 和 PyYAML）：

```bash
pip install pyyaml
python3 scripts/build.py
```

如需重新从微软官方文档仓库同步英文数据：

```bash
git clone --depth 1 --filter=blob:none --sparse https://github.com/MicrosoftDocs/PowerShell-Docs.git
cd PowerShell-Docs && git sparse-checkout set reference/5.1 reference/7.4
cd ..
python3 scripts/extract_docs.py /path/to/PowerShell-Docs
python3 scripts/build.py
```

## 目录结构

```
ps-explainer/
├── dist/index.html          # 最终生成的单文件离线网页
├── data/
│   ├── docs.json            # 从 PowerShell-Docs 提取的英文帮助数据
│   └── zh/                  # 可自行编辑的中文数据 YAML 文件
├── src/
│   ├── parser.js            # 纯 JS PowerShell 命令拆解器
│   ├── template.html        # 页面模板
│   ├── styles.css           # 深色/浅色主题样式
│   └── app.js               # 前端交互逻辑
└── scripts/
    ├── extract_docs.py      # 英文帮助提取脚本
    └── build.py             # 单文件打包脚本
```

## 许可与致谢

- 英文帮助文档与参数数据提取自 [MicrosoftDocs/PowerShell-Docs](https://github.com/MicrosoftDocs/PowerShell-Docs)，版权归 Microsoft 所有，遵循 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) 协议。
- 本工具代码与中文讲解部分仅供学习交流，可自由修改和本地使用。
