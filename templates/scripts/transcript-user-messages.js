'use strict';
// Everything the USER typed in a Claude Code session, in order, from the original transcript (.jsonl). For closing a
// session after a compaction: the summary flattens exactly the decisions and instructions that must not be lost.
// Printed, each with its time:
//   - ordinary messages, and slash commands with the text typed after them
//   - messages sent WHILE Claude was working. Claude Code stores them differently (an attachment of type
//     "queued_command", not a "user" entry), so a reader that looks only at "user" entries skips them without a sign.
//     Not rare: 85 of them in 29 of 60 recent sessions
//   - answers to multiple-choice questions (AskUserQuestion): decisions, stored as tool results
// Left out, because the user did not write them: other tool results, hook and system text, skill bodies, task
// notifications, messages from other sessions, subagents. Every compaction is marked.
// Usage: node transcript-user-messages.js <session.jsonl | --current> <out.txt>
//   --current = the session that runs this command (by CLAUDE_CODE_SESSION_ID). The output holds the user's own words:
//   write it to a temporary folder and delete it when done.
const fs = require('fs');
const os = require('os');
const path = require('path');
let [file, out] = process.argv.slice(2);
if (!file || !out) { console.error('usage: node transcript-user-messages.js <session.jsonl | --current> <out.txt>'); process.exit(2); }
if (file === '--current') {
  const id = process.env.CLAUDE_CODE_SESSION_ID || '';
  const root = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects');
  let dirs = []; try { dirs = fs.readdirSync(root); } catch (e) { /* reported below */ }
  file = /^[\w-]+$/.test(id) ? dirs.map(d => path.join(root, d, id + '.jsonl')).find(f => fs.existsSync(f)) : undefined;
  if (!file) { console.error(id ? `no transcript of session ${id} under ${root}` : 'CLAUDE_CODE_SESSION_ID is not set: give the path of the .jsonl'); process.exit(3); }
}

const blocks = c => (Array.isArray(c) ? c.filter(Boolean) : []);
const textOf = c => (typeof c === 'string' ? c : blocks(c).filter(b => b.type === 'text').map(b => b.text || '').join('\n'));
const clean = t => t.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim();
const tag = (t, name) => { const m = t.match(new RegExp('<' + name + '>([^]*?)</' + name + '>')); return m ? m[1].trim() : ''; };
// No origin = an older version, or a message sent through the SDK (a bot): still the user.
const fromUser = origin => !origin || !origin.kind || origin.kind === 'human';

const count = { messages: 0, midRun: 0, answers: 0, commands: 0, compactions: 0 };
const seen = new Set();      // the same entry can be written more than once
const questions = new Set(); // ids of AskUserQuestion calls
let o = '';
function add(time, text, images, kind) {
  const body = [clean(text), images ? `[${images} image${images > 1 ? 's' : ''}]` : ''].filter(Boolean).join('\n');
  if (!body) return false;
  count.messages++;
  o += `\n===== ${count.messages} · ${time || ''}${kind ? ' · ' + kind : ''}\n${body}\n`;
  return true;
}

for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
  if (!line) continue;
  let r; try { r = JSON.parse(line); } catch (e) { continue; }
  if (r.isSidechain) continue;
  if (r.uuid) { if (seen.has(r.uuid)) continue; seen.add(r.uuid); }

  if (r.type === 'attachment') {
    const a = r.attachment || {};
    if (a.type !== 'queued_command' || a.isMeta || r.isMeta || (a.commandMode && a.commandMode !== 'prompt') || !fromUser(a.origin)) continue;
    const id = a.source_uuid || a.delivery_id;
    if (id) { if (seen.has(id)) continue; seen.add(id); }
    if (add(a.timestamp || r.timestamp, textOf(a.prompt), blocks(a.prompt).filter(b => b.type === 'image').length, 'sent while Claude was working')) count.midRun++;
    continue;
  }

  const c = r.message && r.message.content;
  if (r.type === 'assistant') { for (const b of blocks(c)) if (b.type === 'tool_use' && b.name === 'AskUserQuestion') questions.add(b.id); continue; }
  if (r.type !== 'user' || !r.message) continue;

  const results = blocks(c).filter(b => b.type === 'tool_result');
  if (results.length) {
    for (const b of results) if (questions.has(b.tool_use_id) && add(r.timestamp, textOf(b.content), 0, 'answer to a question')) count.answers++;
    continue;
  }
  const t = textOf(c).trim();
  if (r.isCompactSummary || t.startsWith('This session is being continued')) { count.compactions++; o += `\n######## COMPACTION ${count.compactions} (${r.timestamp || ''}) ########\n`; continue; }
  if (r.isMeta || !fromUser(r.origin)) continue;
  // Older versions do not always mark these.
  if (/^(Base directory for this skill:|Another Claude session sent a message|\[Cross-session )/.test(t)) continue;
  if (/^<command-(name|message)>/.test(t)) {
    const name = tag(t, 'command-name');
    if (name && add(r.timestamp, `${name} ${tag(t, 'command-args')}`, 0, 'command')) count.commands++;
    continue;
  }
  if (/^<(system-reminder|task-notification|local-command)/.test(t) && !/<pasted_content/.test(t) && !clean(t).replace(/<(task-notification|local-command[^>]*)>[\s\S]*/, '').trim()) continue;
  add(r.timestamp, t, blocks(c).filter(b => b.type === 'image').length, '');
}
fs.writeFileSync(out, o);
console.log(JSON.stringify({ out, ...count, chars: o.length }));
