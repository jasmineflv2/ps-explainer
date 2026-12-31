# 中文讲解数据（可自行修改/补充）

这里的 YAML 文件是工具里所有中文内容的来源。修改后运行 `python3 scripts/build.py` 重新生成网页。

| 文件 | 内容 |
| --- | --- |
| `commands-*.yaml` | 常用命令的中文讲解（文件名随意，只要以 `commands-` 开头都会被读取） |
| `syntax.yaml` | 符号、运算符、特殊变量、通用参数的讲解（`$_`、`|`、`-eq`、`-ErrorAction`…） |
| `verbs.yaml` | 动词（Get/Set/New…）的含义，用于给未收录的 `动词-名词` 命令做大致解释 |
| `external.yaml` | 外部程序（git、winget、ipconfig…）的简单说明 |
| `aliases.yaml` | Windows PowerShell 5.1 默认别名表 |
| `danger.yaml` | 危险命令识别规则 |

## commands-*.yaml 格式

```yaml
Get-ChildItem:                 # 命令全名，大小写与官方一致
  category: 文件与目录          # 只能从下方“分类列表”中选
  level: safe                  # safe=只读安全 | modify=会修改系统或文件 | danger=高危不可逆
  summary: 列出文件夹里的文件和子文件夹（相当于 cmd 的 dir、Linux 的 ls）。
  detail: |                    # 可选：2~5 句通俗讲解，面向初学者
    ……
  params:                      # 常用参数，键名为官方参数名（不带 -）
    Path: 要列出的位置，不写就是当前目录。可以用通配符，如 C:\Logs\*.txt
    Recurse: 递归：把所有子文件夹里的内容也一起列出来。
  examples:
    - code: Get-ChildItem -Path C:\Logs -Filter *.log -Recurse
      zh: 在 C:\Logs 及其所有子文件夹中查找 .log 文件
  notes:                       # 可选：注意事项 / 易错点
    - ……
  related: [Get-Item, Set-Location]   # 可选：相关命令
```

### 内置英文文档没有收录的命令

官方文档仓库只包含 PowerShell 核心模块。像 `Test-NetConnection`、`Get-NetIPAddress`、`Get-Disk`
这类 Windows 自带但属于其他模块的命令，需要额外写上这些字段，解析器才能正确识别参数：

```yaml
Test-NetConnection:
  undocumented: true           # 标记：没有英文原文
  module: NetTCPIP
  aliases: [tnc]
  syntax: Test-NetConnection [[-ComputerName] <string>] [-Port <int>] [-TraceRoute] [-InformationLevel <string>]
  params:
    ComputerName: { zh: 要测试的目标主机名或 IP。, position: 0, aliases: [RemoteAddress, cn] }
    Port: { zh: 测试指定 TCP 端口是否能连通。, aliases: [RemotePort] }
    TraceRoute: { zh: 路由跟踪，相当于 tracert。, switch: true }
```

`params` 的值可以是一段文字，也可以是 `{ zh, position, switch, aliases }` 对象。

## 分类列表

文件与目录、文件内容、管道与对象、格式化与输出、文本与数据转换、进程与服务、系统与硬件、网络、
安全与权限、注册表与配置、远程与作业、模块与帮助、变量与会话、其他
