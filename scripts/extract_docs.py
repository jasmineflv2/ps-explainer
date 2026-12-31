#!/usr/bin/env python3
"""从 MicrosoftDocs/PowerShell-Docs 提取命令帮助，生成 data/docs.json。

用法:
    git clone --depth 1 --filter=blob:none --sparse https://github.com/MicrosoftDocs/PowerShell-Docs.git
    cd PowerShell-Docs && git sparse-checkout set reference/5.1 reference/7.4
    python3 scripts/extract_docs.py /path/to/PowerShell-Docs

文档内容版权归 Microsoft，采用 CC BY 4.0 协议发布。
"""
import json
import re
import sys
from pathlib import Path

import yaml

BASE_VERSION = "5.1"
PS7_VERSION = "7.4"

# 长度限制，控制打包后的 HTML 体积
MAX_DESC = 2500
MAX_PARAM_DESC = 900
MAX_EXAMPLES = 6
MAX_EXAMPLE_TEXT = 600


def clean_inline(text: str) -> str:
    """去掉链接，保留 `code` 和 **bold**。"""
    text = re.sub(r"\[([^\]]+)\]\(xref:[^)]+\)", r"\1", text)
    text = re.sub(r"<xref:([^>]+)>", r"`\1`", text)
    text = re.sub(r"\[([^\]]+)\]\([^)]+\)", r"\1", text)
    return text


def reflow(md: str) -> str:
    """把硬换行的段落合并成一行，保留代码块、列表、提示块的结构。"""
    out, para = [], []
    in_code = False

    def flush():
        if para:
            out.append(" ".join(p.strip() for p in para))
            para.clear()

    for line in md.split("\n"):
        if line.strip().startswith("```"):
            flush()
            out.append(line.rstrip())
            in_code = not in_code
            continue
        if in_code:
            out.append(line.rstrip())
            continue
        s = line.strip()
        if not s:
            flush()
            out.append("")
        elif re.match(r"^([-*]|\d+\.)\s", s) or s.startswith(">") or s.startswith("#") or s.startswith("|"):
            flush()
            out.append(s)
        elif para or not out or out[-1] == "":
            para.append(s)
        else:
            # 列表项的续行
            out[-1] = out[-1] + " " + s
    flush()
    text = "\n".join(out)
    text = re.sub(r"\n{3,}", "\n\n", text).strip()
    return clean_inline(text)


def truncate(text: str, limit: int) -> str:
    if len(text) <= limit:
        return text
    cut = text[:limit]
    # 不要截断在代码块中间
    if cut.count("```") % 2 == 1:
        cut = cut[: cut.rfind("```")]
    pos = max(cut.rfind("\n\n"), cut.rfind(". "))
    if pos > limit * 0.5:
        cut = cut[: pos + 1]
    return cut.rstrip() + " …"


def split_sections(body: str, level: str):
    """按标题拆分，返回 [(title, content)]。"""
    pattern = re.compile(rf"^{level} (.+)$", re.M)
    parts = []
    matches = list(pattern.finditer(body))
    for i, m in enumerate(matches):
        end = matches[i + 1].start() if i + 1 < len(matches) else len(body)
        parts.append((m.group(1).strip(), body[m.end():end].strip("\n")))
    return parts


def parse_position(pos):
    if pos is None:
        return None
    s = str(pos).strip()
    return int(s) if s.isdigit() else None


def parse_params(section: str):
    params = []
    for title, content in split_sections(section, "###"):
        if not title.startswith("-"):
            continue  # CommonParameters 等
        name = title[1:].strip()
        yaml_blocks = re.findall(r"```yaml\n(.*?)```", content, re.S)
        desc = re.split(r"```yaml", content)[0]
        info = {"name": name, "desc": truncate(reflow(desc), MAX_PARAM_DESC)}
        positions, required, aliases, ptype, pipeline, accepted = [], False, [], "", False, ""
        for blk in yaml_blocks:
            try:
                y = yaml.safe_load(blk) or {}
            except yaml.YAMLError:
                y = {}
                for ln in blk.splitlines():
                    if ":" in ln:
                        k, v = ln.split(":", 1)
                        y[k.strip()] = v.strip()
            ptype = ptype or str(y.get("Type") or "")
            a = y.get("Aliases")
            if a and not aliases:
                aliases = [x.strip() for x in str(a).split(",") if x.strip()]
            p = parse_position(y.get("Position"))
            if p is not None:
                positions.append(p)
            if str(y.get("Required", "")).lower().startswith("true"):
                required = True
            if str(y.get("Accept pipeline input", "")).lower().startswith("true"):
                pipeline = True
            accepted = accepted or str(y.get("Accepted values") or "")
        info["type"] = ptype.replace("System.Management.Automation.", "").replace("System.", "")
        info["switch"] = "SwitchParameter" in ptype
        if aliases:
            info["aliases"] = aliases
        if positions:
            info["position"] = min(positions)
        if required:
            info["required"] = True
        if pipeline:
            info["pipeline"] = True
        if accepted:
            info["accepted"] = accepted
        params.append(info)
    return params


def parse_examples(section: str):
    examples = []
    for title, content in split_sections(section, "###")[:MAX_EXAMPLES]:
        title = re.sub(r"^Example \d+\s*[:-]?\s*", "", title, flags=re.I)
        codes = re.findall(r"```(?:powershell|PowerShell|ps)\n(.*?)```", content, re.S)
        if not codes:
            continue
        text = re.sub(r"```.*?```", "", content, flags=re.S)
        examples.append({
            "title": clean_inline(title),
            "code": "\n".join(c.strip() for c in codes[:2]),
            "text": truncate(reflow(text), MAX_EXAMPLE_TEXT),
        })
    return examples


def parse_file(path: Path):
    raw = path.read_text(encoding="utf-8").replace("\r\n", "\n")
    if "## SYNTAX" not in raw:
        return None
    fm = {}
    m = re.match(r"^---\n(.*?)\n---\n", raw, re.S)
    if m:
        try:
            fm = yaml.safe_load(m.group(1)) or {}
        except yaml.YAMLError:
            fm = {}
        raw = raw[m.end():]
    title_m = re.search(r"^# (\S+)", raw, re.M)
    name = (title_m.group(1) if title_m else path.stem).strip()
    sections = dict(split_sections(raw, "##"))
    syntax = re.findall(r"```\n?(.*?)```", sections.get("SYNTAX", ""), re.S)
    url = str(fm.get("online version") or "").split("&")[0].split("?")[0]
    raw_aliases = fm.get("aliases") or []
    aliases = []
    for a in raw_aliases:
        if isinstance(a, dict) and None in a and a[None] is None:
            aliases.append("?")
        elif isinstance(a, str) and not a.startswith("{"):
            aliases.append(a)
    return {
        "name": name,
        "module": fm.get("Module Name") or path.parent.name,
        "synopsis": reflow(sections.get("SYNOPSIS", "")),
        "syntax": [re.sub(r"\s*\n\s*", " ", s.strip()) for s in syntax],
        "desc": truncate(reflow(sections.get("DESCRIPTION", "")), MAX_DESC),
        "params": parse_params(sections.get("PARAMETERS", "")),
        "examples": parse_examples(sections.get("EXAMPLES", "")),
        "aliases": aliases,
        "url": url,
    }


def collect(ref_dir: Path):
    result = {}
    for md in sorted(ref_dir.glob("*/*.md")):
        info = parse_file(md)
        if info:
            result[info["name"].lower()] = info
    return result


def main():
    if len(sys.argv) < 2:
        print(__doc__)
        sys.exit(1)
    docs_root = Path(sys.argv[1]) / "reference"
    base = collect(docs_root / BASE_VERSION)
    ps7 = collect(docs_root / PS7_VERSION)

    for key, cmd in base.items():
        cmd["ps"] = "both" if key in ps7 else "5"
    # PowerShell 7 新增的命令也收录，方便识别 AI 给出的 PS7 写法
    for key, cmd in ps7.items():
        if key not in base:
            cmd["ps"] = "7"
            base[key] = cmd

    out = Path(__file__).resolve().parent.parent / "data" / "docs.json"
    out.parent.mkdir(exist_ok=True)
    commands = sorted(base.values(), key=lambda c: c["name"].lower())
    out.write_text(json.dumps(commands, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    counts = {k: sum(1 for c in commands if c["ps"] == k) for k in ("both", "5", "7")}
    print(f"wrote {len(commands)} commands -> {out} ({out.stat().st_size // 1024} KB) {counts}")


if __name__ == "__main__":
    main()
