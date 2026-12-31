#!/usr/bin/env python3
"""合并 data/docs.json 与 data/zh/*.yaml，打包生成完全离线的单文件 HTML。

用法:
    python3 scripts/build.py
输出:
    dist/index.html （双击即可使用，无需任何服务器或联网）
"""
import glob
import json
import sys
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT / "data"
ZH_DIR = DATA_DIR / "zh"
SRC_DIR = ROOT / "src"
OUT_PATH = ROOT / "dist" / "index.html"

CATEGORY_ORDER = [
    "文件与目录",
    "文件内容",
    "管道与对象",
    "格式化与输出",
    "文本与数据转换",
    "进程与服务",
    "系统与硬件",
    "网络",
    "安全与权限",
    "注册表与配置",
    "远程与作业",
    "模块与帮助",
    "变量与会话",
    "其他",
]


def load_yaml(path: Path):
    return yaml.safe_load(path.read_text(encoding="utf-8")) or {}


def infer_category(cmd: dict, verb: str) -> str:
    m = cmd.get("module", "")
    name = cmd.get("name", "")
    if "Net" in m or "Dns" in m or "Web" in name or "Rest" in name:
        return "网络"
    if "Security" in m or "Acl" in name or "Credential" in name or "ExecutionPolicy" in name or "LocalAccounts" in m or "Certificate" in name:
        return "安全与权限"
    if "Registry" in name or "ItemProperty" in name:
        return "注册表与配置"
    if "Process" in name or "Service" in name:
        return "进程与服务"
    if "Job" in name or "PSSession" in name or "WSMan" in m or "Workflow" in m or "ScheduledJob" in m:
        return "远程与作业"
    if "Format-" in name or "Out-" in name or "Write-" in name:
        return "格式化与输出"
    if "Convert" in name or "Csv" in name or "Json" in name or "Xml" in name or "String" in name:
        return "文本与数据转换"
    if "Module" in name or "Help" in name or "Command" in name or "Alias" in name or "PSSnapin" in name:
        return "模块与帮助"
    if "Variable" in name or "History" in name or "Transcript" in name or "Host" in m or "PSReadLine" in m:
        return "变量与会话"
    if "Item" in name or "Path" in name or "Location" in name or "Archive" in name:
        return "文件与目录"
    if "Content" in name:
        return "文件内容"
    if "Object" in name or "Member" in name:
        return "管道与对象"
    if "EventLog" in name or "WinEvent" in name or "Cim" in m or "Wmi" in name or "Computer" in name or "Disk" in name or "Volume" in name:
        return "系统与硬件"
    return "其他"


def normalize_undocumented_params(params_dict: dict):
    out = []
    for pname, val in (params_dict or {}).items():
        if isinstance(val, dict):
            item = {
                "name": pname,
                "zh": val.get("zh", ""),
                "desc": "",
                "type": val.get("type", ""),
                "switch": bool(val.get("switch", False)),
            }
            if val.get("position") is not None:
                item["position"] = val["position"]
            if val.get("aliases"):
                item["aliases"] = val["aliases"]
            out.append(item)
        else:
            out.append({
                "name": pname,
                "zh": str(val),
                "desc": "",
                "type": "",
                "switch": False,
            })
    return out


def build_db():
    docs = json.loads((DATA_DIR / "docs.json").read_text(encoding="utf-8"))
    aliases_data = load_yaml(ZH_DIR / "aliases.yaml")
    verbs = load_yaml(ZH_DIR / "verbs.yaml")
    external = load_yaml(ZH_DIR / "external.yaml")
    syntax = load_yaml(ZH_DIR / "syntax.yaml")
    danger = load_yaml(ZH_DIR / "danger.yaml")

    zh_cmds = {}
    for path in sorted(glob.glob(str(ZH_DIR / "commands-*.yaml"))):
        part = load_yaml(Path(path))
        for k, v in part.items():
            if k in zh_cmds:
                print(f"警告: 命令 {k} 在多个 YAML 中重复定义，后者覆盖前者。", file=sys.stderr)
            zh_cmds[k] = v

    # 构建反向别名映射（命令全名 -> [别名列表]）
    alias_map = aliases_data.get("aliases", {})
    reverse_aliases = {}
    for al, target in alias_map.items():
        reverse_aliases.setdefault(target.lower(), []).append(al)

    common_params = set((syntax.get("common_params") or {}).keys())
    commands_by_key = {}
    warnings = []

    for doc in docs:
        name = doc["name"]
        key = name.lower()
        verb = name.split("-", 1)[0] if "-" in name else ""
        verb_info = verbs.get(verb)

        merged_aliases = sorted(set(doc.get("aliases") or []) | set(reverse_aliases.get(key, [])))
        zh = zh_cmds.get(name)
        zh_clean = None
        if zh:
            official_params = {p["name"] for p in doc.get("params", [])}
            for pk in (zh.get("params") or {}):
                if pk not in official_params and pk not in common_params:
                    warnings.append(f"{name}: 参数 -{pk} 不在官方文档中")
            zh_clean = {
                "summary": zh.get("summary", ""),
                "detail": (zh.get("detail") or "").strip(),
                "params": zh.get("params") or {},
                "examples": zh.get("examples") or [],
                "notes": zh.get("notes") or [],
                "related": zh.get("related") or [],
            }
            # Attach zh directly onto params for fast parser lookups
            for p in doc.get("params", []):
                if p["name"] in zh_clean["params"]:
                    p["zh"] = zh_clean["params"][p["name"]]

        category = (zh or {}).get("category") or infer_category(doc, verb)
        level = (zh or {}).get("level") or (verb_info or {}).get("level") or "modify"

        # Trim bulky fields only where unused to keep single-file HTML fast & light
        entry = {
            "name": name,
            "module": doc.get("module", ""),
            "ps": doc.get("ps", "5"),
            "category": category,
            "level": level,
            "curated": bool(zh_clean),
            "undocumented": False,
            "aliases": merged_aliases,
            "synopsis": doc.get("synopsis", ""),
            "syntax": doc.get("syntax", [])[:3],
            "desc": doc.get("desc", ""),
            "params": doc.get("params", []),
            "examples": doc.get("examples", [])[:4],
            "url": doc.get("url", ""),
            "verb": verb,
            "verb_level": (verb_info or {}).get("level", "modify"),
        }
        if zh_clean:
            entry["zh"] = zh_clean
        commands_by_key[key] = entry

    # Append undocumented Windows/PowerShellGet commands defined in YAML
    for name, zh in zh_cmds.items():
        key = name.lower()
        if key in commands_by_key:
            continue
        if not zh.get("undocumented"):
            warnings.append(f"{name}: 未在 docs.json 中找到且未标记 undocumented: true")
            continue
        verb = name.split("-", 1)[0] if "-" in name else ""
        verb_info = verbs.get(verb)
        merged_aliases = sorted(set(zh.get("aliases") or []) | set(reverse_aliases.get(key, [])))
        params = normalize_undocumented_params(zh.get("params") or {})
        zh_params_text = {p["name"]: p["zh"] for p in params if p.get("zh")}
        entry = {
            "name": name,
            "module": zh.get("module", "Windows"),
            "ps": zh.get("ps", "both"),
            "category": zh.get("category", "其他"),
            "level": zh.get("level", "safe"),
            "curated": True,
            "undocumented": True,
            "aliases": merged_aliases,
            "synopsis": zh.get("summary", ""),
            "syntax": [zh["syntax"]] if zh.get("syntax") else [],
            "desc": "",
            "params": params,
            "examples": [],
            "url": "",
            "verb": verb,
            "verb_level": (verb_info or {}).get("level", "modify"),
            "zh": {
                "summary": zh.get("summary", ""),
                "detail": (zh.get("detail") or "").strip(),
                "params": zh_params_text,
                "examples": zh.get("examples") or [],
                "notes": zh.get("notes") or [],
                "related": zh.get("related") or [],
            },
        }
        commands_by_key[key] = entry

    commands = sorted(commands_by_key.values(), key=lambda c: (0 if c["curated"] else 1, c["name"].lower()))

    if warnings:
        print("校验警告:", file=sys.stderr)
        for w in warnings:
            print("  -", w, file=sys.stderr)

    return {
        "categories": CATEGORY_ORDER,
        "commands": commands,
        "aliases": alias_map,
        "alias_notes": aliases_data.get("notes", {}),
        "ps7_removed_aliases": aliases_data.get("ps7_removed", []),
        "verbs": verbs,
        "external": external,
        "syntax": syntax,
        "danger_rules": danger.get("rules", []),
        "stats": {
            "total": len(commands),
            "curated": sum(1 for c in commands if c["curated"]),
            "ps5_only": sum(1 for c in commands if c["ps"] == "5"),
            "ps7_only": sum(1 for c in commands if c["ps"] == "7"),
            "undocumented": sum(1 for c in commands if c["undocumented"]),
            "external": len(external),
            "aliases": len(alias_map),
        },
    }


def main():
    db = build_db()
    # Escape </script> inside JSON to avoid breaking inline script tag
    db_json = json.dumps(db, ensure_ascii=False, separators=(",", ":")).replace("</", "<\\/")

    tpl = (SRC_DIR / "template.html").read_text(encoding="utf-8")
    css = (SRC_DIR / "styles.css").read_text(encoding="utf-8")
    parser_js = (SRC_DIR / "parser.js").read_text(encoding="utf-8")
    app_js = (SRC_DIR / "app.js").read_text(encoding="utf-8")

    html = (
        tpl.replace("/*__CSS__*/", css)
        .replace("/*__DATA__*/", f"window.PS_DB = {db_json};")
        .replace("/*__PARSER__*/", parser_js)
        .replace("/*__APP__*/", app_js)
    )

    OUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    OUT_PATH.write_text(html, encoding="utf-8")
    size_kb = OUT_PATH.stat().st_size / 1024
    print(f"built {OUT_PATH} ({size_kb:.1f} KB) stats={db['stats']}")


if __name__ == "__main__":
    main()
