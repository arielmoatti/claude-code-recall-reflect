'use strict';
// Tests for transcript-user-messages.js, on made-up transcripts.   node transcript-user-messages.test.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const SCRIPT = path.join(__dirname, 'transcript-user-messages.js');
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'transcript-test-'));
let ok = 0, bad = 0;
const check = (name, good, extra) => { good ? ok++ : bad++; console.log(`  ${good ? 'ok  ' : 'FAIL'} ${name}${good ? '' : ' | ' + String(extra).slice(0, 500)}`); };
let id = 0;
const user = (content, more = {}) => ({ type: 'user', uuid: 'u' + (++id), timestamp: `2026-01-01T10:00:${String(id).padStart(2, '0')}Z`, message: { role: 'user', content }, ...more });
const queued = (prompt, a = {}, more = {}) => ({ type: 'attachment', uuid: 'q' + (++id), timestamp: '2026-01-01T11:00:00Z', attachment: { type: 'queued_command', commandMode: 'prompt', origin: { kind: 'human' }, source_uuid: 's' + id, prompt, ...a }, ...more });
function run(entries, raw = '') {
  const f = path.join(T, 't.jsonl'), out = path.join(T, 'o.txt');
  fs.writeFileSync(f, entries.map(e => JSON.stringify(e)).join('\n') + '\n' + raw);
  const r = spawnSync(process.execPath, [SCRIPT, f, out], { encoding: 'utf8' });
  return { text: fs.existsSync(out) ? fs.readFileSync(out, 'utf8') : '', info: r.status === 0 ? JSON.parse(r.stdout) : {}, code: r.status, err: r.stderr };
}

let r = run([user('first'), queued([{ type: 'text', text: 'in the middle' }]), user([{ type: 'text', text: 'last' }])]);
check('a message sent while Claude works is printed, in its place, and marked', r.info.messages === 3 && r.info.midRun === 1 && r.text.indexOf('first') < r.text.indexOf('in the middle') && r.text.indexOf('in the middle') < r.text.indexOf('last') && /sent while Claude was working\nin the middle/.test(r.text), r.text + r.err);
r = run([queued('plain text, no origin', { origin: undefined })]);
check('mid-run text without an origin (older versions, bots) counts as the user', r.info.midRun === 1 && /plain text, no origin/.test(r.text), r.text);
r = run([queued('<task-notification>x</task-notification>', { commandMode: 'task-notification', origin: { kind: 'task-notification' } }), queued('from a peer', { origin: { kind: 'peer' }, isMeta: true }), queued('a reminder', { isMeta: true })]);
check('notifications, other sessions and reminders are not the user', r.info.messages === 0, r.text);
const twice = queued('only once');
r = run([twice, twice, { ...twice, uuid: 'another' }]);
check('the same mid-run message written again is printed once', r.info.messages === 1, r.text);

r = run([{ type: 'assistant', uuid: 'a1', message: { content: [{ type: 'tool_use', id: 't1', name: 'AskUserQuestion', input: {} }, { type: 'tool_use', id: 't2', name: 'Bash', input: {} }] } },
  user([{ type: 'tool_result', tool_use_id: 't1', content: 'Your questions have been answered: "Which?"="The second"' }]), user([{ type: 'tool_result', tool_use_id: 't2', content: 'command output' }])]);
check('an answer to AskUserQuestion is printed; other tool results are not', r.info.answers === 1 && /answer to a question\nYour questions.*The second/.test(r.text) && !/command output/.test(r.text), r.text);

r = run([user('<command-message>note</command-message>\n<command-name>/note</command-name>\n<command-args>keep this decision</command-args>'), user('<local-command-stdout>done</local-command-stdout>'), user('Long text of the command file', { isMeta: true })]);
check('a slash command is printed with what was typed after it, without its output or its file', r.info.commands === 1 && r.info.messages === 1 && /· command\n\/note keep this decision/.test(r.text), r.text);

r = run([user('Base directory for this skill: x'), user('Another Claude session sent a message:\nhello'), user('[Cross-session idle notice] x'), user('peer text', { origin: { kind: 'peer' } }), user('hook text', { isMeta: true }), user('a subagent prompt', { isSidechain: true }), user('<task-notification>x</task-notification>', { origin: { kind: 'task-notification' } })]);
check('skills, peers, hooks, subagents and notifications are left out, also when not marked', r.info.messages === 0, r.text);

r = run([user('before'), user('This session is being continued from a previous conversation...', { isCompactSummary: true }), user('after')]);
check('a compaction is marked, and its summary is not printed as a message', r.info.compactions === 1 && r.info.messages === 2 && /before[\s\S]*COMPACTION 1[\s\S]*after/.test(r.text) && !/previous conversation/.test(r.text), r.text);
r = run([user('<system-reminder>system</system-reminder>real words<system-reminder>more</system-reminder>')]);
check('system reminders are cut out of a message, its own words stay', /\nreal words\n/.test(r.text) && !/system<|more/.test(r.text), r.text);
r = run([user('<system-reminder>only system</system-reminder>')]);
check('a message with nothing but a system reminder is not printed', r.info.messages === 0, r.text);
r = run([user([{ type: 'image', source: {} }]), user([{ type: 'image', source: {} }, { type: 'image', source: {} }, { type: 'text', text: 'see these' }]), queued([{ type: 'text', text: 'and this' }, { type: 'image', source: {} }])]);
check('images are noted, also when a message is nothing but an image', r.info.messages === 3 && /\n\[1 image\]\n/.test(r.text) && /see these\n\[2 images\]/.test(r.text) && /and this\n\[1 image\]/.test(r.text), r.text);
r = run([user('ok')], 'a broken line {\n\n');
check('a broken line is skipped', r.code === 0 && r.info.messages === 1, r.err);
const cur = env => spawnSync(process.execPath, [SCRIPT, '--current', path.join(T, 'c.txt')], { encoding: 'utf8', env: { ...process.env, CLAUDE_CONFIG_DIR: T, ...env } });
fs.mkdirSync(path.join(T, 'projects', 'some-project'), { recursive: true });
fs.writeFileSync(path.join(T, 'projects', 'some-project', 'abc-123.jsonl'), JSON.stringify(user('current session')) + '\n');
let c = cur({ CLAUDE_CODE_SESSION_ID: 'abc-123' });
check('--current finds the transcript of the running session', c.status === 0 && /current session/.test(fs.readFileSync(path.join(T, 'c.txt'), 'utf8')), c.stderr);
check('--current for an unknown session, an odd id, or no id: says so', cur({ CLAUDE_CODE_SESSION_ID: 'nope' }).status === 3 && cur({ CLAUDE_CODE_SESSION_ID: '../abc-123' }).status === 3 && /not set/.test(cur({ CLAUDE_CODE_SESSION_ID: '' }).stderr));
check('without arguments it explains itself',spawnSync(process.execPath, [SCRIPT], { encoding: 'utf8' }).status === 2);

fs.rmSync(T, { recursive: true, force: true });
console.log(`\n${ok} ok, ${bad} failed`);
process.exit(bad ? 1 : 0);
