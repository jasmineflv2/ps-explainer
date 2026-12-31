/* Pure JS simplified PowerShell command parser & explainer.
 * Works both in the browser (window.PSParser) and in Node.js (module.exports).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.PSParser = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const LEVEL_RANK = { safe: 0, modify: 1, danger: 2 };
  const LEVEL_LABEL = {
    safe: '只读安全',
    modify: '会修改系统或文件',
    danger: '高危不可逆',
  };

  function maxLevel(a, b) {
    return (LEVEL_RANK[b] || 0) > (LEVEL_RANK[a] || 0) ? b : a;
  }

  /**
   * Tokenize a PowerShell command string while preserving exact source offsets
   * so the UI can highlight every token in place and link it to its explanation.
   */
  function tokenize(input) {
    const tokens = [];
    const n = input.length;
    let i = 0;

    function push(type, start, end, extra) {
      tokens.push(Object.assign({ type, text: input.slice(start, end), start, end }, extra || {}));
    }

    function readBalanced(start, openCh, closeCh) {
      let depth = 0;
      let j = start;
      while (j < n) {
        const ch = input[j];
        if (ch === '`') {
          j += 2;
          continue;
        }
        if (ch === "'") {
          j++;
          while (j < n) {
            if (input[j] === "'" && input[j + 1] === "'") { j += 2; continue; }
            if (input[j] === "'") { j++; break; }
            j++;
          }
          continue;
        }
        if (ch === '"') {
          j++;
          while (j < n) {
            if (input[j] === '`') { j += 2; continue; }
            if (input[j] === '"') { j++; break; }
            j++;
          }
          continue;
        }
        if (ch === '#') {
          while (j < n && input[j] !== '\n') j++;
          continue;
        }
        if (ch === openCh) depth++;
        else if (ch === closeCh) {
          depth--;
          if (depth === 0) return j + 1;
        }
        j++;
      }
      return n;
    }

    while (i < n) {
      const ch = input[i];

      // Whitespace (preserve newlines as sep if meaningful? treat spaces as skipped)
      if (ch === ' ' || ch === '\t' || ch === '\r') {
        i++;
        continue;
      }
      if (ch === '\n') {
        push('newline', i, i + 1);
        i++;
        continue;
      }

      // Backtick line continuation
      if (ch === '`' && (input[i + 1] === '\n' || (input[i + 1] === '\r' && input[i + 2] === '\n'))) {
        const end = input[i + 1] === '\r' ? i + 3 : i + 2;
        push('continuation', i, end);
        i = end;
        continue;
      }

      // Comment
      if (ch === '#') {
        const start = i;
        while (i < n && input[i] !== '\n') i++;
        push('comment', start, i);
        continue;
      }

      // Two-char / multi-char redirections and separators
      if (input.startsWith('*>&1', i) || input.startsWith('2>&1', i) || input.startsWith('3>&1', i) || input.startsWith('4>&1', i)) {
        push('redir', i, i + 4);
        i += 4;
        continue;
      }
      if (input.startsWith('2>>', i)) {
        push('redir', i, i + 3);
        i += 3;
        continue;
      }
      if (input.startsWith('2>', i) || input.startsWith('>>', i) || input.startsWith('*>', i)) {
        push('redir', i, i + 2);
        i += 2;
        continue;
      }
      if (ch === '>') {
        push('redir', i, i + 1);
        i++;
        continue;
      }
      if (input.startsWith('&&', i) || input.startsWith('||', i)) {
        push('sep', i, i + 2);
        i += 2;
        continue;
      }
      if (ch === '|') {
        push('pipe', i, i + 1);
        i++;
        continue;
      }
      if (ch === ';') {
        push('sep', i, i + 1);
        i++;
        continue;
      }
      if (input.startsWith('+=', i) || input.startsWith('-=', i)) {
        push('op', i, i + 2);
        i += 2;
        continue;
      }
      if (ch === '=' && input[i + 1] !== '>') {
        push('op', i, i + 1);
        i++;
        continue;
      }

      // Hashtable @{ ... }
      if (ch === '@' && input[i + 1] === '{') {
        const end = readBalanced(i + 1, '{', '}');
        push('hashtable', i, end);
        i = end;
        continue;
      }
      // Array subexpression @( ... )
      if (ch === '@' && input[i + 1] === '(') {
        const end = readBalanced(i + 1, '(', ')');
        push('arrayexpr', i, end);
        i = end;
        continue;
      }
      // Splatting @var
      if (ch === '@' && /[A-Za-z_]/.test(input[i + 1] || '')) {
        const start = i;
        i++;
        while (i < n && /[A-Za-z0-9_]/.test(input[i])) i++;
        push('splatting', start, i);
        continue;
      }

      // Subexpression $( ... )
      if (ch === '$' && input[i + 1] === '(') {
        const end = readBalanced(i + 1, '(', ')');
        push('subexpr', i, end);
        i = end;
        continue;
      }

      // Scriptblock { ... }
      if (ch === '{') {
        const end = readBalanced(i, '{', '}');
        push('scriptblock', i, end);
        i = end;
        continue;
      }

      // Grouping parens ( ... )
      if (ch === '(') {
        const end = readBalanced(i, '(', ')');
        push('parens', i, end);
        i = end;
        continue;
      }

      // Here-strings @' ... '@ or @" ... "@
      if ((ch === '@' && input[i + 1] === "'") || (ch === '@' && input[i + 1] === '"')) {
        const q = input[i + 1];
        const start = i;
        const close = q + '@';
        const idx = input.indexOf(close, i + 2);
        i = idx === -1 ? n : idx + 2;
        push(q === "'" ? 'string_single' : 'string_double', start, i);
        continue;
      }

      // Single-quoted string
      if (ch === "'") {
        const start = i;
        i++;
        while (i < n) {
          if (input[i] === "'" && input[i + 1] === "'") { i += 2; continue; }
          if (input[i] === "'") { i++; break; }
          i++;
        }
        push('string_single', start, i);
        continue;
      }

      // Double-quoted string
      if (ch === '"') {
        const start = i;
        i++;
        while (i < n) {
          if (input[i] === '`') { i += 2; continue; }
          if (input[i] === '"') { i++; break; }
          i++;
        }
        push('string_double', start, i);
        continue;
      }

      // Variable ($_, $env:PATH, $item.Name, $?, etc.)
      if (ch === '$') {
        const start = i;
        i++;
        if (input[i] === '?') {
          i++;
          push('var', start, i);
          continue;
        }
        while (i < n && /[A-Za-z0-9_:]/.test(input[i])) i++;
        const varEnd = i;
        // Include dotted property/method chain like $_.Name or $x.Length
        while (i < n && input[i] === '.' && /[A-Za-z_]/.test(input[i + 1] || '')) {
          i++;
          while (i < n && /[A-Za-z0-9_]/.test(input[i])) i++;
        }
        const full = input.slice(start, i);
        const base = input.slice(start, varEnd);
        const isEnv = /^\$env:/i.test(base);
        push(isEnv ? 'env' : 'var', start, i, { baseVar: base, prop: full.slice(varEnd - start) });
        continue;
      }

      // Type cast / static .NET class like [int], [System.IO.Path]::Combine
      if (ch === '[' && /[A-Za-z_]/.test(input[i + 1] || '')) {
        const start = i;
        const end = readBalanced(i, '[', ']');
        i = end;
        if (input.startsWith('::', i)) {
          i += 2;
          while (i < n && /[A-Za-z0-9_]/.test(input[i])) i++;
        }
        push('typecast', start, i);
        continue;
      }

      // Call operator &
      if (ch === '&') {
        push('call', i, i + 1);
        i++;
        continue;
      }

      // Comma (array separator inside args)
      if (ch === ',') {
        push('comma', i, i + 1);
        i++;
        continue;
      }

      // Bare word / parameter / operator / number / path
      const start = i;
      while (i < n) {
        const c = input[i];
        if (c === '`' && i + 1 < n) {
          i += 2;
          continue;
        }
        if (/[\s|;>&,(){}]/.test(c)) break;
        if ((c === '@' && (input[i + 1] === '{' || input[i + 1] === '('))) break;
        i++;
      }
      if (i === start) {
        push('word', i, i + 1);
        i++;
        continue;
      }
      let word = input.slice(start, i);
      // Handle attached colon value on parameter like -Confirm:$false
      let colonVal = null;
      if (word.startsWith('-') && word.includes(':') && !/^-[A-Za-z]+:$/.test(word)) {
        const idx = word.indexOf(':');
        colonVal = word.slice(idx + 1);
        word = word.slice(0, idx);
        push('param', start, i, { colonVal });
        continue;
      }
      push('word', start, i);
    }

    return tokens;
  }

  /** Split flat tokens into pipeline/statement segments. */
  function splitSegments(tokens) {
    const segments = [];
    let current = [];
    let connectorBefore = null;

    function flush(connectorAfter) {
      if (current.length > 0) {
        segments.push({ tokens: current, connectorBefore, connectorAfter: connectorAfter || null });
        current = [];
        connectorBefore = connectorAfter || null;
      } else if (connectorAfter) {
        connectorBefore = connectorAfter;
      }
    }

    for (const tok of tokens) {
      if (tok.type === 'pipe' || tok.type === 'sep' || tok.type === 'newline') {
        if (tok.type === 'newline') {
          flush(null);
        } else {
          flush(tok);
        }
      } else if (tok.type === 'continuation') {
        // ignore line continuation visually
      } else {
        current.push(tok);
      }
    }
    flush(null);
    return segments;
  }

  function createExplainer(db) {
    const cmdMap = new Map();
    for (const c of db.commands) {
      cmdMap.set(c.name.toLowerCase(), c);
    }
    const aliasMap = new Map();
    for (const [k, v] of Object.entries(db.aliases || {})) {
      aliasMap.set(k.toLowerCase(), v);
    }
    const ps7RemovedAliases = new Set((db.ps7_removed_aliases || []).map((a) => a.toLowerCase()));
    const aliasNotes = db.alias_notes || {};
    const externalMap = new Map();
    for (const [k, v] of Object.entries(db.external || {})) {
      externalMap.set(k.toLowerCase(), Object.assign({ name: k }, v));
    }
    const verbsMap = new Map();
    for (const [k, v] of Object.entries(db.verbs || {})) {
      verbsMap.set(k.toLowerCase(), Object.assign({ verb: k }, v));
    }
    const operators = db.syntax?.operators || {};
    const operatorsLower = new Map();
    for (const [k, v] of Object.entries(operators)) {
      operatorsLower.set(k.toLowerCase(), Object.assign({ key: k }, v));
    }
    const variablesLower = new Map();
    for (const [k, v] of Object.entries(db.syntax?.variables || {})) {
      variablesLower.set(k.toLowerCase(), Object.assign({ key: k }, v));
    }
    const special = db.syntax?.special || {};
    const commonParams = db.syntax?.common_params || {};
    const commonParamList = Object.entries(commonParams).map(([name, info]) => ({
      name,
      aliases: info.aliases || [],
      zh: info.zh,
      switch: name === 'Verbose' || name === 'Debug' || name === 'WhatIf' || name === 'Confirm' || name === 'UseBasicParsing',
      common: true,
    }));
    const dangerRules = db.danger_rules || [];

    function resolveParam(cmd, rawParam) {
      const stripped = rawParam.replace(/^-/, '').replace(/:.*$/, '');
      const low = stripped.toLowerCase();
      const params = (cmd && cmd.params ? cmd.params : []).concat(commonParamList);

      // 1. Exact name match
      for (const p of params) {
        if (p.name.toLowerCase() === low) return { param: p, matchType: 'exact' };
      }
      // 2. Exact alias match
      for (const p of params) {
        if ((p.aliases || []).some((a) => a.toLowerCase() === low)) {
          return { param: p, matchType: 'alias' };
        }
      }
      // 3. Unambiguous prefix abbreviation (PowerShell allows e.g. -r for -Recurse, -f for -Force)
      if (low.length >= 1) {
        const matches = params.filter((p) => p.name.toLowerCase().startsWith(low));
        if (matches.length === 1) {
          return { param: matches[0], matchType: 'abbr' };
        }
        if (matches.length > 1) {
          // Only report unique cmdlet params over common ones if unambiguous there
          const cmdOnly = (cmd && cmd.params ? cmd.params : []).filter((p) => p.name.toLowerCase().startsWith(low));
          if (cmdOnly.length === 1) {
            return { param: cmdOnly[0], matchType: 'abbr' };
          }
          return { ambiguous: matches.slice(0, 5).map((m) => '-' + m.name) };
        }
      }
      return null;
    }

    function resolveCommand(rawName) {
      const lower = rawName.toLowerCase();
      const hasExe = lower.endsWith('.exe');
      const noExe = hasExe ? lower.slice(0, -4) : lower;

      // Explicit .exe always resolves to external program (e.g. curl.exe, where.exe, sc.exe)
      if (hasExe) {
        const ext = externalMap.get(noExe);
        if (ext) {
          return { kind: 'external', external: ext, displayName: ext.name + '.exe', rawName };
        }
        return { kind: 'external', external: { name: rawName, summary: '外部 Windows 可执行程序（未在内置词库中收录）。', level: 'modify' }, displayName: rawName, rawName };
      }

      // Check PowerShell cmdlet full name first
      if (cmdMap.has(lower)) {
        return { kind: 'cmdlet', cmd: cmdMap.get(lower), rawName };
      }

      // Check PowerShell aliases (note: curl/wget/sc/where are aliases in 5.1!)
      if (aliasMap.has(lower)) {
        const target = aliasMap.get(lower);
        const cmd = cmdMap.get(target.toLowerCase());
        const ps7Removed = ps7RemovedAliases.has(lower);
        return {
          kind: cmd ? 'alias' : 'alias_unknown',
          alias: rawName,
          aliasTarget: target,
          aliasNote: aliasNotes[lower] || aliasNotes[rawName] || null,
          ps7Removed,
          cmd: cmd || null,
          rawName,
        };
      }

      // Check common external programs
      if (externalMap.has(lower)) {
        const ext = externalMap.get(lower);
        return { kind: 'external', external: ext, displayName: ext.name, rawName };
      }

      // Verb-Noun fallback for unknown PowerShell cmdlets
      const vn = /^([A-Za-z]+)-([A-Za-z0-9]+)$/.exec(rawName);
      if (vn) {
        const verbInfo = verbsMap.get(vn[1].toLowerCase());
        return {
          kind: 'unknown_cmdlet',
          verb: vn[1],
          noun: vn[2],
          verbInfo: verbInfo || null,
          rawName,
        };
      }

      return { kind: 'unknown', rawName };
    }

    function explainSpecialToken(tok, prevOp) {
      if (tok.type === 'comment') {
        return { role: 'comment', label: '注释', desc: special.comment?.desc || '注释不会被执行。' };
      }
      if (tok.type === 'redir') {
        const op = operatorsLower.get(tok.text.toLowerCase()) || operatorsLower.get('>');
        return { role: 'redir', label: op ? op.label : '重定向', desc: op ? op.desc : '将输出重定向到文件或其他流。' };
      }
      if (tok.type === 'env') {
        const envName = tok.baseVar.slice(5);
        return {
          role: 'env',
          label: `环境变量 $env:${envName}`,
          desc: (special.env?.desc || '').replace('$env:变量名', `$env:${envName}`) +
            (tok.prop ? `（访问属性/方法 ${tok.prop}）` : ''),
        };
      }
      if (tok.type === 'var') {
        const info = variablesLower.get(tok.baseVar.toLowerCase());
        if (info) {
          return {
            role: 'var',
            label: info.label + (tok.prop ? ` → ${tok.prop}` : ''),
            desc: info.desc + (tok.prop ? ` 这里访问它的 ${tok.prop.slice(1)} 属性或方法。` : ''),
          };
        }
        return {
          role: 'var',
          label: `变量 ${tok.baseVar}` + (tok.prop ? tok.prop : ''),
          desc: '用户自定义变量，以 $ 开头保存数据或对象。' + (tok.prop ? ` 这里访问它的 ${tok.prop.slice(1)} 成员。` : ''),
        };
      }
      if (tok.type === 'scriptblock') {
        return { role: 'scriptblock', label: special.scriptblock?.label || '脚本块 { ... }', desc: special.scriptblock?.desc || '' };
      }
      if (tok.type === 'hashtable') {
        return { role: 'hashtable', label: special.hashtable?.label || '哈希表 @{ ... }', desc: special.hashtable?.desc || '' };
      }
      if (tok.type === 'subexpr') {
        return { role: 'subexpr', label: special.subexpr?.label || '子表达式 $( ... )', desc: special.subexpr?.desc || '' };
      }
      if (tok.type === 'arrayexpr') {
        return { role: 'arrayexpr', label: special.arrayexpr?.label || '数组表达式 @( ... )', desc: special.arrayexpr?.desc || '' };
      }
      if (tok.type === 'parens') {
        return { role: 'parens', label: special.parens?.label || '分组括号 ( ... )', desc: special.parens?.desc || '' };
      }
      if (tok.type === 'splatting') {
        return { role: 'splatting', label: special.splatting?.label || '参数展开 @var', desc: special.splatting?.desc || '' };
      }
      if (tok.type === 'typecast') {
        return { role: 'typecast', label: special.typecast?.label || '类型 / .NET 静态类', desc: special.typecast?.desc || '' };
      }
      if (tok.type === 'string_single') {
        return { role: 'string', label: special.string_single?.label || '单引号字符串', desc: special.string_single?.desc || '' };
      }
      if (tok.type === 'string_double') {
        return { role: 'string', label: special.string_double?.label || '双引号字符串', desc: special.string_double?.desc || '' };
      }
      if (tok.type === 'call') {
        const op = operatorsLower.get('&');
        return { role: 'syntax', label: op?.label || '调用运算符 &', desc: op?.desc || '' };
      }
      if (tok.type === 'op') {
        const op = operatorsLower.get(tok.text.toLowerCase());
        return { role: 'op', label: op?.label || '运算符', desc: op?.desc || '' };
      }
      return null;
    }

    function explain(rawInput) {
      const input = (rawInput || '').trim();
      if (!input) {
        return { input: '', tokens: [], segments: [], overallLevel: 'safe', warnings: [], empty: true };
      }

      const tokens = tokenize(input);
      const rawSegments = splitSegments(tokens);
      const segments = [];
      let overallLevel = 'safe';
      const warnings = [];
      const seenWarnings = new Set();

      function addWarning(level, reason, segmentIndex) {
        const key = `${level}:${reason}`;
        if (seenWarnings.has(key)) return;
        seenWarnings.add(key);
        warnings.push({ level, reason, segmentIndex });
        overallLevel = maxLevel(overallLevel, level);
      }

      rawSegments.forEach((seg, segIdx) => {
        const stoks = seg.tokens;
        const items = [];
        let cmdIndex = -1;
        let resolved = null;
        let segLevel = 'safe';
        const usedParams = new Set();
        let positionalCursor = 0;

        // Handle leading comments, dot-source, call operator, or variable assignment
        let scanStart = 0;
        if (stoks[0]?.type === 'comment') {
          const item = {
            token: stoks[0],
            role: 'comment',
            label: '注释',
            desc: special.comment?.desc || '',
            segIdx,
          };
          stoks[0].role = 'comment';
          stoks[0].segIdx = segIdx;
          items.push(item);
          segments.push({ index: segIdx, text: input.slice(stoks[0].start, stoks[stoks.length - 1].end), items, level: 'safe', connectorBefore: seg.connectorBefore, connectorAfter: seg.connectorAfter, resolved: null });
          return;
        }

        // Detect assignment like $x = Get-Process
        if (stoks.length >= 3 && (stoks[0].type === 'var' || stoks[0].type === 'env') && (stoks[1].text === '=' || stoks[1].text === '+=' || stoks[1].text === '-=')) {
          const vExp = explainSpecialToken(stoks[0]);
          const oExp = explainSpecialToken(stoks[1]);
          stoks[0].role = vExp.role; stoks[0].segIdx = segIdx;
          stoks[1].role = 'op'; stoks[1].segIdx = segIdx;
          items.push(Object.assign({ token: stoks[0], segIdx }, vExp));
          items.push(Object.assign({ token: stoks[1], segIdx }, oExp));
          scanStart = 2;
        }

        // Detect leading call operator & or dot-source .
        if (stoks[scanStart]?.type === 'call') {
          const exp = explainSpecialToken(stoks[scanStart]);
          stoks[scanStart].role = 'syntax'; stoks[scanStart].segIdx = segIdx;
          items.push(Object.assign({ token: stoks[scanStart], segIdx }, exp));
          scanStart++;
        } else if (stoks[scanStart]?.text === '.' && stoks[scanStart + 1]) {
          const op = operatorsLower.get('.');
          stoks[scanStart].role = 'syntax'; stoks[scanStart].segIdx = segIdx;
          items.push({ token: stoks[scanStart], segIdx, role: 'syntax', label: op?.label || '点源运行', desc: op?.desc || '' });
          scanStart++;
        }

        // Find command token
        if (stoks[scanStart]) {
          const first = stoks[scanStart];
          if (first.type === 'word') {
            // Check if it's a path or script rather than a cmdlet (e.g. .\script.ps1)
            if (/[\\/]/.test(first.text) || /\.ps1$/i.test(first.text)) {
              resolved = { kind: 'script', rawName: first.text };
              segLevel = 'modify';
              first.role = 'cmd'; first.segIdx = segIdx;
              items.push({
                token: first, segIdx, role: 'cmd',
                label: '脚本或可执行路径',
                desc: `直接运行路径 ${first.text}。运行来自外部的 .ps1 或程序前请确认内容可信。`,
                level: 'modify',
              });
            } else if (/^\d+\.\.\d+$/.test(first.text)) {
              first.role = 'literal'; first.segIdx = segIdx;
              items.push({ token: first, segIdx, role: 'literal', label: '数字范围运算符 ..', desc: `生成从 ${first.text.split('..')[0]} 到 ${first.text.split('..')[1]} 的连续整数数组。` });
            } else {
              resolved = resolveCommand(first.text);
              cmdIndex = scanStart;
              first.role = resolved.kind === 'external' ? 'external' : (resolved.kind === 'unknown' ? 'word' : 'cmd');
              first.segIdx = segIdx;

              if (resolved.kind === 'cmdlet' || resolved.kind === 'alias') {
                const c = resolved.cmd;
                segLevel = c.level || (c.verb_level || 'safe');
                const badges = [];
                if (c.ps === '5') badges.push({ text: '仅 PS 5.1', cls: 'ps5' });
                if (c.ps === '7') badges.push({ text: '仅 PS 7+', cls: 'ps7' });
                if (resolved.kind === 'alias' && resolved.ps7Removed) badges.push({ text: '别名在 PS7 已移除', cls: 'warn' });
                if (c.undocumented) badges.push({ text: 'Windows 模块', cls: 'mod' });
                items.push({
                  token: first, segIdx, role: 'cmd',
                  label: resolved.kind === 'alias' ? `别名 → ${c.name}` : c.name,
                  desc: (resolved.kind === 'alias' ? `这是 **${c.name}** 的默认别名。` : '') +
                    (resolved.aliasNote ? `\n⚠️ ${resolved.aliasNote}` : '') +
                    `\n${c.zh?.summary || c.synopsis || ''}`,
                  level: segLevel,
                  cmdName: c.name,
                  badges,
                });
              } else if (resolved.kind === 'alias_unknown') {
                const vMatch = /^([A-Za-z]+)-/.exec(resolved.aliasTarget);
                const vInfo = vMatch ? verbsMap.get(vMatch[1].toLowerCase()) : null;
                segLevel = vInfo?.level || 'modify';
                items.push({
                  token: first, segIdx, role: 'cmd',
                  label: `别名 → ${resolved.aliasTarget}`,
                  desc: `这是 ${resolved.aliasTarget} 的默认别名。` +
                    (resolved.aliasNote ? `\n⚠️ ${resolved.aliasNote}` : '') +
                    (vInfo ? `\n动词 ${vInfo.verb}（${vInfo.zh}）：${vInfo.desc}` : ''),
                  level: segLevel,
                  badges: resolved.ps7Removed ? [{ text: '别名在 PS7 已移除', cls: 'warn' }] : [],
                });
              } else if (resolved.kind === 'external') {
                const ext = resolved.external;
                segLevel = ext.level || 'modify';
                items.push({
                  token: first, segIdx, role: 'external',
                  label: `外部程序：${resolved.displayName}`,
                  desc: ext.summary + (ext.notes?.length ? '\n提示：' + ext.notes[0] : ''),
                  level: segLevel,
                  badges: [{ text: '外部程序', cls: 'ext' }],
                });
              } else if (resolved.kind === 'unknown_cmdlet') {
                const vInfo = resolved.verbInfo;
                segLevel = vInfo?.level || 'modify';
                items.push({
                  token: first, segIdx, role: 'cmd',
                  label: `未收录 cmdlet（推测）`,
                  desc: vInfo
                    ? `符合 PowerShell“动词-名词”命名规则：动词 **${resolved.verb}** 通常表示“${vInfo.zh}”——${vInfo.desc} 名词部分是 **${resolved.noun}**（可能是 Windows 专用或第三方模块命令）。`
                    : `符合 PowerShell“动词-名词”命名规则（${resolved.rawName}），未在内置词库中收录。`,
                  level: segLevel,
                  badges: [{ text: '未收录', cls: 'mod' }],
                });
              } else {
                const sp = explainSpecialToken(first);
                items.push({
                  token: first, segIdx, role: sp ? sp.role : 'word',
                  label: sp ? sp.label : `表达式 / 参数：${first.text}`,
                  desc: sp ? sp.desc : '可能是外部命令、表达式值、函数名或脚本别名。',
                });
              }
            }
            scanStart++;
          } else {
            // Segment starts with variable, string, parens, etc.
            const exp = explainSpecialToken(first);
            first.role = exp ? exp.role : first.type;
            first.segIdx = segIdx;
            if (exp) items.push(Object.assign({ token: first, segIdx }, exp));
            scanStart++;
          }
        }

        // Now walk the remaining tokens in this segment
        let expectingValueFor = null;
        let seenExtSub = false;
        const cmdObj = resolved && (resolved.kind === 'cmdlet' || resolved.kind === 'alias') ? resolved.cmd : null;
        const extObj = resolved && resolved.kind === 'external' ? resolved.external : null;

        // Special simplified syntax check for Where-Object (e.g. Where-Object CPU -gt 10)
        const isWhereSimplified = cmdObj && cmdObj.name === 'Where-Object' &&
          stoks.slice(scanStart).some((t) => t.type === 'word' && /^-(eq|ne|gt|ge|lt|le|like|notlike|match|notmatch|in|notin|contains|notcontains|ceq|cne|clike|cmatch)$/i.test(t.text));

        for (let idx = scanStart; idx < stoks.length; idx++) {
          const tok = stoks[idx];
          tok.segIdx = segIdx;

          if (tok.type === 'comma') {
            tok.role = 'comma';
            continue;
          }

          // Special constructs / redirections / variables / strings
          const sp = explainSpecialToken(tok);
          if (sp && tok.type !== 'word') {
            tok.role = sp.role;
            if (expectingValueFor) {
              items.push({
                token: tok, segIdx, role: sp.role,
                label: `${sp.label}（-${expectingValueFor.name} 的值）`,
                desc: sp.desc,
              });
              expectingValueFor = null;
            } else if ((tok.type === 'string_single' || tok.type === 'string_double') && cmdObj && cmdObj.params) {
              const candidates = cmdObj.params.filter((p) => p.position === positionalCursor && !usedParams.has(p.name));
              const posParam = candidates.find((p) => !/InputObject|FilterScript/i.test(p.name)) || candidates[0];
              if (posParam && !(isWhereSimplified && posParam.name === 'FilterScript')) {
                usedParams.add(posParam.name);
                positionalCursor++;
                const zh = posParam.zh || cmdObj.zh?.params?.[posParam.name] || '';
                items.push({
                  token: tok, segIdx, role: sp.role,
                  label: `${sp.label}（位置参数 → -${posParam.name}）`,
                  desc: `这里省略了参数名，PowerShell 自动把它绑定给 -${posParam.name}。` + (zh ? `\n${zh}` : ''),
                });
              } else {
                items.push(Object.assign({ token: tok, segIdx }, sp));
              }
            } else {
              items.push(Object.assign({ token: tok, segIdx }, sp));
            }
            continue;
          }

          // External program subcommand or switch hints
          if (extObj && !cmdObj && tok.type === 'word') {
            const subMap = extObj.subcommands || {};
            const matchKey = Object.keys(subMap).find((k) => k.toLowerCase() === tok.text.toLowerCase());
            if (matchKey) {
              tok.role = tok.text.startsWith('-') || tok.text.startsWith('/') ? 'param' : 'subcmd';
              items.push({
                token: tok, segIdx, role: tok.role,
                label: seenExtSub && tok.role === 'subcmd' ? `参数 ${matchKey}` : `子命令 / 选项 ${matchKey}`,
                desc: subMap[matchKey],
              });
              if (tok.role === 'subcmd') seenExtSub = true;
              continue;
            }
            if (tok.text.startsWith('-') || (tok.text.startsWith('/') && /^\/[A-Za-z?]/.test(tok.text))) {
              tok.role = 'param';
              items.push({
                token: tok, segIdx, role: 'param',
                label: `选项 ${tok.text}`,
                desc: `${resolved.displayName} 的命令行参数/开关。`,
              });
              continue;
            }
          }

          // PowerShell operator (-eq, -gt, -like, -match, -and, ...)
          if (tok.type === 'word' && tok.text.startsWith('-')) {
            const opInfo = operatorsLower.get(tok.text.toLowerCase());
            // Note: Where-Object simplified syntax or expression operators take precedence when appropriate
            if (opInfo && (isWhereSimplified || !cmdObj || !resolveParam(cmdObj, tok.text))) {
              tok.role = 'op';
              items.push({
                token: tok, segIdx, role: 'op',
                label: `${opInfo.key}（${opInfo.label}）`,
                desc: opInfo.desc,
              });
              expectingValueFor = null;
              continue;
            }
          }

          // Cmdlet parameter (-Path, -r, -Force, -Confirm:$false)
          if ((tok.type === 'param' || (tok.type === 'word' && /^-[A-Za-z]/.test(tok.text))) && cmdObj) {
            const match = resolveParam(cmdObj, tok.text);
            tok.role = 'param';
            if (match && match.param) {
              const p = match.param;
              usedParams.add(p.name);
              const zh = p.zh || cmdObj.zh?.params?.[p.name] || '';
              const desc = zh || (p.desc ? `（英文原文）${p.desc.slice(0, 180)}` : '官方参数');
              let labelText = `-${p.name}`;
              if (match.matchType === 'abbr') labelText = `${tok.text} → -${p.name}（缩写）`;
              else if (match.matchType === 'alias') labelText = `${tok.text} → -${p.name}（参数别名）`;
              else if (p.common) labelText = `-${p.name}（通用参数）`;
              const extraVal = tok.colonVal ? `\n传入值：\`${tok.colonVal}\`` : '';
              items.push({
                token: tok, segIdx, role: 'param',
                label: labelText,
                desc: desc + extraVal,
                paramType: p.type,
                isSwitch: !!p.switch,
              });
              expectingValueFor = (!p.switch && !tok.colonVal) ? p : null;
            } else if (match && match.ambiguous) {
              items.push({
                token: tok, segIdx, role: 'param',
                label: `缩写不明确：${tok.text}`,
                desc: `可能匹配：${match.ambiguous.join('、')}，PowerShell 会报错“参数不明确”。`,
              });
              expectingValueFor = null;
            } else {
              items.push({
                token: tok, segIdx, role: 'param',
                label: `参数 ${tok.text}`,
                desc: `未在 ${cmdObj.name} 的常用参数列表中匹配到（可能是特定 Provider 或扩展模块的参数）。`,
              });
              expectingValueFor = null;
            }
            continue;
          }

          // Unknown cmdlet parameter
          if (tok.type === 'word' && /^-[A-Za-z]/.test(tok.text)) {
            tok.role = 'param';
            items.push({
              token: tok, segIdx, role: 'param',
              label: `参数 ${tok.text}`,
              desc: '命令行参数（以 - 开头）。',
            });
            continue;
          }

          // Value bound to previous named parameter
          if (expectingValueFor) {
            tok.role = 'value';
            items.push({
              token: tok, segIdx, role: 'value',
              label: `值（对应 -${expectingValueFor.name}）`,
              desc: `传给 -${expectingValueFor.name} 参数的具体内容。`,
            });
            expectingValueFor = null;
            continue;
          }

          // Positional parameter binding for documented cmdlets
          if (cmdObj && cmdObj.params) {
            const candidates = cmdObj.params.filter((p) => p.position === positionalCursor && !usedParams.has(p.name));
            const posParam = candidates.find((p) => !/InputObject/i.test(p.name)) || candidates[0];
            if (posParam && !usedParams.has(posParam.name)) {
              // Avoid binding Where-Object simplified property name as FilterScript wrongly
              if (!(isWhereSimplified && posParam.name === 'FilterScript')) {
                usedParams.add(posParam.name);
                positionalCursor++;
                tok.role = 'value';
                const zh = posParam.zh || cmdObj.zh?.params?.[posParam.name] || '';
                items.push({
                  token: tok, segIdx, role: 'value',
                  label: `位置参数 → -${posParam.name}`,
                  desc: `这里省略了参数名，PowerShell 自动把它绑定给 -${posParam.name}。` + (zh ? `\n${zh}` : ''),
                });
                continue;
              }
            }
          }

          // Fallback word
          tok.role = 'value';
          items.push({
            token: tok, segIdx, role: 'value',
            label: isWhereSimplified ? '属性名 / 比较值' : '参数值',
            desc: isWhereSimplified
              ? '简化版 Where-Object 语法中的属性名或比较值（如 CPU -gt 10）。'
              : '传递给命令的参数值。',
          });
        }

        // Apply per-segment danger rules (stop stacking redundant Recurse warning after Recurse+Force)
        const segText = stoks.length ? input.slice(stoks[0].start, stoks[stoks.length - 1].end) : '';
        let matchedRemoveRecurseForce = false;
        for (const rule of dangerRules) {
          if (rule.cmd) {
            if (!cmdObj || cmdObj.name.toLowerCase() !== rule.cmd.toLowerCase()) continue;
          }
          if (rule.all_params && !rule.all_params.every((p) => usedParams.has(p))) continue;
          if (rule.any_params && !rule.any_params.some((p) => usedParams.has(p))) continue;
          if (rule.cmd === 'Remove-Item' && rule.any_params && rule.any_params.length === 1 && rule.any_params[0] === 'Recurse' && matchedRemoveRecurseForce) {
            continue;
          }
          if (rule.raw_regex) {
            const re = new RegExp(rule.raw_regex, 'i');
            if (!re.test(rule.cmd ? segText : input)) continue;
          }
          if (rule.cmd === 'Remove-Item' && rule.all_params && rule.all_params.includes('Recurse') && rule.all_params.includes('Force')) {
            matchedRemoveRecurseForce = true;
          }
          segLevel = maxLevel(segLevel, rule.level);
          addWarning(rule.level, rule.reason, segIdx);
        }

        // Check PS7-removed alias warning in segment
        if (resolved && resolved.kind === 'alias' && resolved.ps7Removed) {
          // surfaced as badge on item already
        }

        overallLevel = maxLevel(overallLevel, segLevel);

        segments.push({
          index: segIdx,
          text: segText,
          items,
          level: segLevel,
          connectorBefore: seg.connectorBefore ? Object.assign({ info: operatorsLower.get(seg.connectorBefore.text) }, seg.connectorBefore) : null,
          connectorAfter: seg.connectorAfter ? Object.assign({ info: operatorsLower.get(seg.connectorAfter.text) }, seg.connectorAfter) : null,
          resolved,
        });
      });

      // Also run global raw_regex rules not tied to a single cmd (catches multi-pipe patterns like irm ... | iex)
      for (const rule of dangerRules) {
        if (!rule.cmd && rule.raw_regex) {
          const re = new RegExp(rule.raw_regex, 'i');
          if (re.test(input)) {
            addWarning(rule.level, rule.reason, null);
          }
        }
      }

      // Check PS 5.1 unsupported operators (&&, ||)
      for (const tok of tokens) {
        if (tok.text === '&&' || tok.text === '||') {
          addWarning('modify', `检测到 ${tok.text}：Windows PowerShell 5.1 不支持 ${tok.text}（这是 PowerShell 7+ 才有的语法），在 5.1 里会报语法错误。`, tok.segIdx);
        }
      }

      return {
        input,
        tokens,
        segments,
        overallLevel,
        overallLabel: LEVEL_LABEL[overallLevel],
        warnings,
        empty: false,
      };
    }

    return { explain, tokenize, resolveCommand, resolveParam };
  }

  return { createExplainer, tokenize, LEVEL_LABEL, LEVEL_RANK };
});
