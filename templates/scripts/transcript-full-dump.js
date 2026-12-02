'use strict';
// Full dump of a Claude Code session transcript (.jsonl), for a /burn that works from the transcript.
// Every user/assistant text, every tool call in full (Write/Edit with their content), every tool result in full:
// voice-note transcripts, mails that were read, messages sent and data written live only in calls and results.
// Left out: images, and Read results of reference files (global skills, project memory, LOAD/BURN settings,
// CLAUDE.md) plus whatever --skip matches. A left-out Read still shows as one line with its size.
// Messages the user sent WHILE Claude was working are not here: transcript-user-messages.js prints them.
// Lean by default: the output of Claude's own work (shell, file reads and edits, searches: builds, tests, deploys,
// code), and the code it wrote (Write/Edit of a code file: the file is on disk), are cut to their first and last
// lines, because they are most of a long transcript and almost never hold knowledge the documentation lacks. Kept in full: errors, and every other tool (web pages, mail and chat
// connectors, browsers, agents, questions), where the outside world came in. A shell command or a file path that
// matches --keep is kept in full too: use it for tools that read mail, messages or transcripts through the shell.
//   node transcript-full-dump.js <session.jsonl> <outdir> [--skip <regex>]... [--keep <regex>]... [--full] [--part <chars>] [--stats]
//   -> <outdir>/part01.txt, part02.txt ... (about 42 KB each, split on entry boundaries)
//   --full keeps every result whole. --stats prints only the sizes per kind and writes nothing. The output holds
//   the user's own words: temporary folder only, deleted when done.
const fs = require('fs');
const path = require('path');

const args = process.argv.slice(2);
const src = args[0], outDir = args[1];
if (!src || !outDir) { console.error('usage: node transcript-full-dump.js <session.jsonl> <outdir> [--skip <regex>]... [--keep <regex>]... [--full] [--part <chars>] [--stats]'); process.exit(2); }
const SKIP = [/\.claude[\\/]skills[\\/]/i, /[\\/]memory[\\/][^\\/]+\.md$/i, /[\\/](LOAD|LOAD_PERSONAL|BURN_CONFIG|BURN_PERSONAL|CLAUDE)\.md$/i];
const KEEP = [];
let PART = 42000;
for (let i = 2; i < args.length; i++) {
  if (args[i] === '--skip') SKIP.push(new RegExp(args[++i], 'i'));
  else if (args[i] === '--keep') KEEP.push(new RegExp(args[++i], 'i'));
  else if (args[i] === '--part') PART = parseInt(args[++i], 10);
}
const LEAN = !args.includes('--full');
// Claude's own work. Anything not named here (WebFetch, mcp__*, Agent, AskUserQuestion ...) stays whole.
const OWN = new Set(['Bash', 'PowerShell', 'Read', 'Edit', 'MultiEdit', 'Write', 'NotebookEdit', 'Glob', 'Grep', 'ToolSearch', 'TaskStop', 'TodoWrite']);
const CODE = /\.(c?m?[jt]sx?|css|scss|html?|astro|vue|svelte|jsonc?|ya?ml|toml|py|ps1|sh|sql)$/i;
const SHORT = 3000, HEAD_LINES = 20, TAIL_LINES = 10;
function lean(t) {
  if (t.length <= SHORT) return t;
  const lines = t.split('\n');
  const head = lines.slice(0, HEAD_LINES).join('\n').slice(0, 2000);
  const tail = lines.length > HEAD_LINES ? lines.slice(Math.max(HEAD_LINES, lines.length - TAIL_LINES)).join('\n').slice(-1500) : '';
  return `${head}\n[... ${t.length - head.length - tail.length} chars of own-work output cut (lean dump; --full or --keep keeps it) ...]\n${tail}`;
}

const idToTool = {};
const out = [];
const stats = {};
const add = (cat, s) => { stats[cat] = (stats[cat] || 0) + s.length; out.push(s); };
for (const ln of fs.readFileSync(src, 'utf8').split('\n')) {
  if (!ln.trim()) continue;
  let o; try { o = JSON.parse(ln); } catch { continue; }
  // only the conversation: other entry types (api-request-blob ...) are copies of injected context
  if (o.isSidechain || !o.message || (o.type !== 'user' && o.type !== 'assistant')) continue;
  const m = o.message, ts = (o.timestamp || '').slice(11, 19);
  if (typeof m.content === 'string') { if (o.type === 'user') add('user', `\n##### USER ${o.timestamp}\n${m.content}`); continue; }
  if (!Array.isArray(m.content)) continue;
  for (const c of m.content) {
    if (c.type === 'text' && c.text.trim()) add(o.type, `\n##### ${o.type.toUpperCase()} ${o.timestamp}\n${c.text}`);
    else if (c.type === 'tool_use') {
      idToTool[c.id] = { name: c.name, input: c.input };
      const i = c.input || {};
      let d = c.name === 'Write' ? `${i.file_path}\n----- content -----\n${i.content}\n----- end -----`
        : c.name === 'Edit' ? `${i.file_path}\n----- old -----\n${i.old_string}\n----- new -----\n${i.new_string}\n----- end -----`
        : JSON.stringify(i, null, 1);
      // code Claude wrote is on disk; a written document, draft or message stays whole
      if (LEAN && (c.name === 'Write' || c.name === 'Edit') && CODE.test(i.file_path || '') && !KEEP.some(r => r.test(i.file_path))) {
        const before = d.length;
        d = lean(d);
        if (d.length < before) stats['cut: ' + c.name + ' (code)'] = (stats['cut: ' + c.name + ' (code)'] || 0) + before - d.length;
      }
      add('tool_input', `\n[TOOL ${ts}] ${c.name}: ${d}`);
    } else if (c.type === 'tool_result') {
      const tool = idToTool[c.tool_use_id] || {};
      const fp = tool.input && tool.input.file_path;
      let t = Array.isArray(c.content) ? c.content.map(x => x.type === 'text' ? x.text : `[${x.type} omitted]`).join('\n') : String(c.content || '');
      if (tool.name === 'Read' && fp && SKIP.some(r => r.test(fp))) {
        stats['left out: ' + fp] = (stats['left out: ' + fp] || 0) + t.length;
        t = `[Read of ${path.basename(fp)}: ${t.length} chars, left out (reference file)]`;
      } else if (LEAN && OWN.has(tool.name) && !c.is_error) {
        const what = (tool.input && (tool.input.command || tool.input.file_path)) || '';
        if (!KEEP.some(r => r.test(what))) {
          const before = t.length;
          t = lean(t);
          if (t.length < before) stats['cut: ' + tool.name] = (stats['cut: ' + tool.name] || 0) + before - t.length;
        }
      }
      add('result_' + (tool.name || '?'), `[RESULT ${tool.name || '?'}${c.is_error ? ' ERROR' : ''}]\n${t}`);
    }
  }
}
const total = out.reduce((a, s) => a + s.length + 1, 0);
if (args.includes('--stats')) { console.log(JSON.stringify(stats, null, 1)); console.log('total', total); process.exit(0); }
fs.mkdirSync(outDir, { recursive: true });
let part = 1, buf = '';
const flush = () => { fs.writeFileSync(path.join(outDir, `part${String(part).padStart(2, '0')}.txt`), buf); part++; buf = ''; };
for (const s of out) { if (buf && buf.length + s.length > PART) flush(); buf += s + '\n'; }
if (buf) flush();
console.log(JSON.stringify({ parts: part - 1, chars: total, dir: outDir }));
