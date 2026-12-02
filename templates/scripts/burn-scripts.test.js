'use strict';
// Tests for burn-clean.js, transcript-full-dump.js and transcript-agent-briefs.js, on made-up data in a temporary
// folder. Usage: node burn-scripts.test.js   (exit 1 on any failure)
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const T = fs.mkdtempSync(path.join(os.tmpdir(), 'burn-scripts-test-'));
let failed = 0, passed = 0;
const check = (name, ok, extra) => { if (ok) { passed++; console.log('  ok   ' + name); } else { failed++; console.log('  FAIL ' + name + (extra ? '\n       ' + extra : '')); } };
const run = (script, ...args) => { const r = spawnSync(process.execPath, [path.join(__dirname, script), ...args], { encoding: 'utf8', windowsHide: true }); return { code: r.status, out: (r.stdout || '') + (r.stderr || '') }; };
const put = (f, s = 'x') => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, s); return f; };

(async () => {
  // burn-clean.js
  const tmp = path.join(T, 'proj', '.claude', 'tmp');
  const mine = path.join(tmp, 'sess-20260101-100000');
  const other = put(path.join(tmp, 'sess-20260101-110000', 'work.txt'));
  const root = put(path.join(tmp, 'note.txt'));
  put(path.join(mine, 'a.txt')); put(path.join(mine, 'deep', 'b.txt'));
  let r = run('burn-clean.js', mine);
  check('clean: the session folder is gone, with its file count', !fs.existsSync(mine) && /Cleaned: .* - 2 files/.test(r.out), r.out);
  check('clean: a parallel session and the tmp root are untouched', fs.existsSync(other) && fs.existsSync(root));
  r = run('burn-clean.js', mine);
  check('clean: already gone is fine', r.code === 0 && r.out.includes('already gone'), r.out);
  for (const bad of [tmp, path.join(T, 'proj'), path.join(T, 'proj', '.claude', 'tmp', 'sess-1', '..', '..'), path.join(mine, '..', 'note.txt')]) {
    r = run('burn-clean.js', bad);
    check('clean: refuses ' + path.relative(T, path.resolve(bad)), r.code === 0 && r.out.startsWith('REFUSED') && fs.existsSync(other) && fs.existsSync(root), r.out);
  }
  fs.mkdirSync(path.join(tmp, 'sess-20260101-120000'));
  r = run('burn-clean.js', '--sweep-empty', tmp);
  check('sweep: removes only the empty session folder', !fs.existsSync(path.join(tmp, 'sess-20260101-120000')) && fs.existsSync(other) && /removed 1 empty.*kept 1/.test(r.out), r.out);
  r = run('burn-clean.js', '--sweep-empty', path.join(T, 'proj'));
  check('sweep: refuses a folder that is not .claude/tmp', r.out.startsWith('REFUSED'), r.out);
  if (process.platform === 'win32') {
    const held = path.join(tmp, 'sess-20260101-130000'); put(path.join(held, 'c.txt'));
    const child = spawn(process.execPath, ['-e', 'setTimeout(()=>{},20000)'], { cwd: held, stdio: 'ignore', windowsHide: true });
    await new Promise((ok) => setTimeout(ok, 800));
    r = run('burn-clean.js', held);
    check('clean: a folder in use is emptied, reported, and still exit 0', r.code === 0 && r.out.includes('DIRECTORY ITSELF SURVIVED') && fs.readdirSync(held).length === 0, r.out);
    child.kill();
    await new Promise((ok) => child.on('exit', ok));
  }

  // the transcript scripts
  const line = (o) => JSON.stringify(o);
  const at = '2026-01-01T10:00:00.000Z';
  const say = (type, content) => line({ type, timestamp: at, message: { content } });
  const use = (id, name, input) => ({ type: 'tool_use', id, name, input });
  const res = (id, text) => ({ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text }, { type: 'image' }] });
  const src = put(path.join(T, 'abcdefgh-1.jsonl'), [
    say('user', 'FIRST MESSAGE'),
    say('assistant', [{ type: 'text', text: 'AN ANSWER' }, use('t1', 'Read', { file_path: '/home/me/.claude/skills/x.md' }), use('t2', 'Read', { file_path: '/proj/mail.txt' }), use('t3', 'Write', { file_path: '/proj/new.txt', content: 'WRITTEN CONTENT' })]),
    say('user', [res('t1', 'SKILL TEXT'), res('t2', 'MAIL TEXT')]),
    say('assistant', [use('t4', 'Agent', { description: 'Overview step', prompt: 'BRIEF ONE for the pipeline' }), use('t5', 'Agent', { description: 'One-off', prompt: 'look something up' })]),
    say('assistant', 'a text that only mentions "tool_use"'),
    line({ type: 'assistant', isSidechain: true, timestamp: at, message: { content: [{ type: 'text', text: 'SUBAGENT TEXT' }] } }),
    '{ not json', '',
  ].join('\n'));
  const dump = path.join(T, 'dump');
  r = run('transcript-full-dump.js', src, dump);
  const all = fs.readdirSync(dump).map((f) => fs.readFileSync(path.join(dump, f), 'utf8')).join('');
  check('dump: texts, calls and results are there', r.code === 0 && ['FIRST MESSAGE', 'AN ANSWER', 'WRITTEN CONTENT', 'MAIL TEXT', 'BRIEF ONE'].every((x) => all.includes(x)), r.out);
  check('dump: a skill read is one line, images and subagents are left out', !all.includes('SKILL TEXT') && all.includes('Read of x.md') && all.includes('[image omitted]') && !all.includes('SUBAGENT TEXT'));
  run('transcript-full-dump.js', src, path.join(T, 'dump2'), '--skip', 'mail.txt$');
  check('dump: --skip leaves out one more file', !fs.readFileSync(path.join(T, 'dump2', 'part01.txt'), 'utf8').includes('MAIL TEXT'));
  run('transcript-full-dump.js', src, path.join(T, 'dump3'), '--part', '60');
  check('dump: split into parts, nothing lost', fs.readdirSync(path.join(T, 'dump3')).length > 3 && fs.readdirSync(path.join(T, 'dump3')).sort().map((f) => fs.readFileSync(path.join(T, 'dump3', f), 'utf8')).join('') === all);
  r = run('transcript-full-dump.js', src, path.join(T, 'dump4'), '--stats');
  check('dump: --stats writes nothing', r.out.includes('total') && !fs.existsSync(path.join(T, 'dump4')));

  // lean by default: own-work output is cut, the outside world and errors stay whole
  const long = (tag) => Array.from({ length: 300 }, (_, i) => `${tag} line ${i}`).join('\n') + `\n${tag} LAST`;
  const errRes = (id, text) => ({ type: 'tool_result', tool_use_id: id, is_error: true, content: [{ type: 'text', text }] });
  const src2 = put(path.join(T, 'abcdefgh-2.jsonl'), [
    say('assistant', [use('b1', 'Bash', { command: 'npm run build' }), use('b2', 'Bash', { command: 'node wa.mjs read 123' }), use('b3', 'WebFetch', { url: 'https://example.com' }), use('b4', 'Bash', { command: 'npm test' }), use('b5', 'Read', { file_path: '/proj/src/app.js' })]),
    say('user', [res('b1', long('BUILD')), res('b2', long('CHAT')), res('b3', long('PAGE')), errRes('b4', long('FAIL')), res('b5', long('CODE'))]),
    say('assistant', [use('b6', 'Write', { file_path: '/proj/src/new.js', content: long('SOURCE') }), use('b7', 'Write', { file_path: '/proj/draft-mail.md', content: long('DRAFT') })]),
    line({ type: 'api-request-blob', timestamp: at, message: { role: 'user', content: [{ type: 'text', text: 'INJECTED CONTEXT COPY' }] } }),
  ].join('\n'));
  const read = (d) => fs.readdirSync(d).map((f) => fs.readFileSync(path.join(d, f), 'utf8')).join('');
  run('transcript-full-dump.js', src2, path.join(T, 'dump5'), '--keep', 'wa\\.mjs');
  const leanOut = read(path.join(T, 'dump5'));
  check('lean: a long build output keeps its first and last lines only', leanOut.includes('BUILD line 0') && leanOut.includes('BUILD LAST') && !leanOut.includes('BUILD line 150') && leanOut.includes('own-work output cut'));
  check('lean: a file read is cut the same way', leanOut.includes('CODE line 0') && !leanOut.includes('CODE line 150'));
  check('lean: --keep, a web page and an error stay whole', ['CHAT line 150', 'PAGE line 150', 'FAIL line 150'].every((x) => leanOut.includes(x)));
  check('lean: written code is cut, a written document stays whole', leanOut.includes('SOURCE line 0') && !leanOut.includes('SOURCE line 150') && leanOut.includes('DRAFT line 150'));
  check('dump: copies of injected context are left out', !leanOut.includes('INJECTED CONTEXT COPY'));
  run('transcript-full-dump.js', src2, path.join(T, 'dump6'), '--full');
  check('lean: --full keeps everything', ['BUILD line 150', 'CODE line 150', 'CHAT line 150'].every((x) => read(path.join(T, 'dump6')).includes(x)));
  r = run('transcript-full-dump.js', src2, path.join(T, 'dump7'), '--stats');
  check('lean: --stats reports what was cut', r.out.includes('"cut: Bash"') && r.out.includes('"cut: Read"'), r.out);

  const briefs = path.join(T, 'briefs');
  r = run('transcript-agent-briefs.js', briefs, src);
  check('briefs: one file per call, with the whole prompt', r.code === 0 && fs.readdirSync(briefs).length === 2 && fs.readFileSync(path.join(briefs, fs.readdirSync(briefs)[0]), 'utf8').includes('BRIEF ONE for the pipeline'), r.out);
  run('transcript-agent-briefs.js', path.join(T, 'briefs2'), src, '--grep', 'PIPELINE');
  check('briefs: --grep filters, case-insensitive', fs.readdirSync(path.join(T, 'briefs2')).length === 1);
  check('both scripts explain their usage', run('transcript-full-dump.js').code === 2 && run('transcript-agent-briefs.js').code === 1);
})().catch((e) => { failed++; console.log('  CRASH ' + (e.stack || e)); }).finally(() => {
  try { fs.rmSync(T, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch (e) { console.log('  (left behind: ' + T + ')'); }
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
});
