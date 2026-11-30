'use strict';
// Extract every Agent/Task brief (the `prompt` of each call) from session transcripts, one .md file per call.
// For the /burn check "agent briefs are artifacts": find the briefs of a process that will run again and save them
// to <project>/.claude/cases/<case>/briefs/. Read-only on the transcripts. The output holds the user's data: write
// it to a temporary folder and delete it when done.
//   node transcript-agent-briefs.js <outDir> <file.jsonl> [more.jsonl ...] [--grep <regex>]
//   --grep keeps only prompts that match the regex (case-insensitive).
const fs = require('fs');
const path = require('path');
const args = process.argv.slice(2);
const gi = args.indexOf('--grep');
const KEY = gi >= 0 ? new RegExp(args.splice(gi, 2)[1], 'i') : null;
const [out, ...files] = args;
if (!out || !files.length) { console.error('usage: node transcript-agent-briefs.js <outDir> <file.jsonl> [...] [--grep <regex>]'); process.exit(1); }
fs.mkdirSync(out, { recursive: true });
let n = 0;
for (const f of files) {
  for (const l of fs.readFileSync(f, 'utf8').split('\n')) {
    if (!l.includes('"tool_use"')) continue;
    let j; try { j = JSON.parse(l); } catch (e) { continue; }
    const content = j.message && j.message.content;
    for (const c of (Array.isArray(content) ? content : [])) {
      if (c.type !== 'tool_use' || !['Agent', 'Task'].includes(c.name)) continue;
      const p = (c.input && c.input.prompt) || '';
      if (KEY && !KEY.test(p)) continue;
      n++;
      const name = String(n).padStart(2, '0') + '-' + path.basename(f).slice(0, 8) + '-' + (j.timestamp || '').slice(0, 16).replace(/[:T-]/g, '') + '.md';
      fs.writeFileSync(path.join(out, name), `# ${c.input.description || ''}\n# ${j.timestamp || ''} ${path.basename(f)} model=${c.input.model || ''} effort=${c.input.effort || ''}\n\n${p}\n`);
      console.log(name, '|', c.input.description || '', '|', p.length, 'chars');
    }
  }
}
console.log(n, 'briefs ->', out);
