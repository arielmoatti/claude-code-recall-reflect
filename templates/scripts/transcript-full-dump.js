'use strict';
// Full dump of a Claude Code session transcript (.jsonl), for a /burn that works from the transcript.
// Every user/assistant text, every tool call in full (Write/Edit with their content), every tool result in full:
// voice-note transcripts, mails that were read, messages sent and data written live only in calls and results.
// Left out: images, and Read results of reference files (global skills, project memory, LOAD/BURN settings,
// CLAUDE.md) plus whatever --skip matches. A left-out Read still shows as one line with its size.
// Messages the user sent WHILE Claude was working are not here: transcript-user-messages.js prints them.
//   node transcript-full-dump.js <session.jsonl> <outdir> [--skip <regex>]... [--part <chars>] [--stats]
//   -> <outdir>/part01.txt, part02.txt ... (about 42 KB each, split on entry boundaries)
//   --stats prints only the sizes per kind and writes nothing. The output holds the user's own words: temporary
//   folder only, deleted when done.
const fs = require('fs');
const path = require('path');

const args = process.argv.slice(2);
const src = args[0], outDir = args[1];
if (!src || !outDir) { console.error('usage: node transcript-full-dump.js <session.jsonl> <outdir> [--skip <regex>]... [--part <chars>] [--stats]'); process.exit(2); }
const SKIP = [/\.claude[\\/]skills[\\/]/i, /[\\/]memory[\\/][^\\/]+\.md$/i, /[\\/](LOAD|LOAD_PERSONAL|BURN_CONFIG|BURN_PERSONAL|CLAUDE)\.md$/i];
let PART = 42000;
for (let i = 2; i < args.length; i++) {
  if (args[i] === '--skip') SKIP.push(new RegExp(args[++i], 'i'));
  else if (args[i] === '--part') PART = parseInt(args[++i], 10);
}

const idToTool = {};
const out = [];
const stats = {};
const add = (cat, s) => { stats[cat] = (stats[cat] || 0) + s.length; out.push(s); };
for (const ln of fs.readFileSync(src, 'utf8').split('\n')) {
  if (!ln.trim()) continue;
  let o; try { o = JSON.parse(ln); } catch { continue; }
  if (o.isSidechain || !o.message) continue;
  const m = o.message, ts = (o.timestamp || '').slice(11, 19);
  if (typeof m.content === 'string') { if (o.type === 'user') add('user', `\n##### USER ${o.timestamp}\n${m.content}`); continue; }
  if (!Array.isArray(m.content)) continue;
  for (const c of m.content) {
    if (c.type === 'text' && c.text.trim()) add(o.type, `\n##### ${o.type.toUpperCase()} ${o.timestamp}\n${c.text}`);
    else if (c.type === 'tool_use') {
      idToTool[c.id] = { name: c.name, input: c.input };
      const i = c.input || {};
      const d = c.name === 'Write' ? `${i.file_path}\n----- content -----\n${i.content}\n----- end -----`
        : c.name === 'Edit' ? `${i.file_path}\n----- old -----\n${i.old_string}\n----- new -----\n${i.new_string}\n----- end -----`
        : JSON.stringify(i, null, 1);
      add('tool_input', `\n[TOOL ${ts}] ${c.name}: ${d}`);
    } else if (c.type === 'tool_result') {
      const tool = idToTool[c.tool_use_id] || {};
      const fp = tool.input && tool.input.file_path;
      let t = Array.isArray(c.content) ? c.content.map(x => x.type === 'text' ? x.text : `[${x.type} omitted]`).join('\n') : String(c.content || '');
      if (tool.name === 'Read' && fp && SKIP.some(r => r.test(fp))) {
        stats['left out: ' + fp] = (stats['left out: ' + fp] || 0) + t.length;
        t = `[Read of ${path.basename(fp)}: ${t.length} chars, left out (reference file)]`;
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
