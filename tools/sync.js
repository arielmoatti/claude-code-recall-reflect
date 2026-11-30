#!/usr/bin/env node
'use strict';
// Puts /burn, /load and their scripts from this repo into ~/.claude, and never overwrites a change made on that
// computer. templates/ is the only place these files are edited; what this writes is a copy.
//
//   node tools/sync.js                  install what is missing, update what is ours
//   node tools/sync.js --check          change nothing; exit 1 if a copy is missing, out of date, or was edited directly
//   node tools/sync.js --force          also replace a copy that was edited directly (it is backed up first)
//   node tools/sync.js --verify         check this repo itself: the manifest, the files, the scripts and their tests
// Options:
//   --with-tests       also copy the scripts' test files (for whoever maintains the repo)
//   --only-missing     install only: every file that already exists is left alone
//   --only-existing    update only: a command that is not installed is not added. A missing script is added only
//                      when the command that uses it is installed and was not edited
//   --claude-dir <dir> instead of ~/.claude        --backup-dir <dir>   where replaced files are kept
//   --json             one JSON object instead of text
//
// A local file counts as ours when it equals the current version, the version this tool installed last time
// (recorded in <claude-dir>/recall-reflect.json), any version in this repo's git history, or a version that shipped
// elsewhere ("olderVersions" in templates/manifest.json). Line endings, a BOM and blank ends do not count.
// Anything else was edited on that computer: it is left as it is and reported.
//
// Exit: 0 done (with --check: everything is current) · 1 something needs a person (edited, or --check found a
// difference) · 2 failed, and every file is back as it was.

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const argv = process.argv.slice(2);
const has = (n) => argv.includes('--' + n);
const val = (n) => { const i = argv.indexOf('--' + n); return i >= 0 ? argv[i + 1] : undefined; };
const FLAGS = ['check', 'force', 'verify', 'with-tests', 'only-missing', 'only-existing', 'json'];
const VALUES = ['claude-dir', 'backup-dir'];

const CLAUDE = path.resolve(val('claude-dir') || process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'));
const RECORD = path.join(CLAUDE, 'recall-reflect.json');
const ALLOWED = /^(commands\/(burn|load)\.md|scripts\/[a-z0-9-]+(\.test)?\.js)$/; // nothing else is ever written
const FIRST_LINE = { 'commands/burn.md': ['צרוב', 'save the session'], 'commands/load.md': ['/load'] };

const normal = (b) => b.toString('utf8').replace(/^﻿/, '').replace(/\r\n/g, '\n').trimEnd() + '\n';
const hash = (text) => crypto.createHash('sha256').update(text.trimEnd()).digest('hex');
const readJson = (f, fallback) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return fallback; } };
const git = (args) => { const r = spawnSync('git', ['-C', ROOT, ...args], { windowsHide: true, maxBuffer: 1e8 }); return r.status === 0 ? r.stdout : null; };
// Only this repo's own git counts: an unpacked copy can sit inside another repo.
const ownGit = () => { const top = git(['rev-parse', '--show-cdup']); return top !== null && top.toString('utf8').trim() === ''; };

function loadManifest() {
  const problems = [];
  let m = null;
  try { m = JSON.parse(fs.readFileSync(path.join(ROOT, 'templates', 'manifest.json'), 'utf8')); } catch (e) { return { problems: ['templates/manifest.json: ' + e.message] }; }
  if (!/^\d+\.\d+\.\d+$/.test(m.version || '')) problems.push('manifest: no version');
  if (!Array.isArray(m.files) || !m.files.length) return { problems: ['manifest: no files'] };
  const targets = new Set();
  for (const f of m.files) {
    if (!ALLOWED.test(f.to || '')) problems.push('manifest: not an allowed target: ' + f.to);
    if (!/^templates\/[\w./-]+$/.test(f.from || '') || f.from.includes('..')) { problems.push('manifest: not an allowed source: ' + f.from); continue; }
    if (!['command', 'script', 'test'].includes(f.kind)) problems.push('manifest: unknown kind of ' + f.to);
    if (targets.has(f.to)) problems.push('manifest: listed twice: ' + f.to);
    targets.add(f.to);
    let text = '';
    try { text = normal(fs.readFileSync(path.join(ROOT, f.from))); } catch (e) { problems.push(f.from + ': ' + e.message); continue; }
    if (text.trim().length < 200) problems.push(f.from + ': empty or cut short');
    f.text = text;
    f.hash = hash(text);
    // A command's first line is its description: that is what makes it come up, or keeps it manual.
    const first = text.split('\n')[0];
    if (f.kind === 'command' && (/^\s*(#|---|<|>)/.test(first) || !(FIRST_LINE[f.to] || []).every((w) => first.includes(w)))) problems.push(f.from + ': the first line must be the description');
    if (f.kind !== 'command') {
      const r = spawnSync(process.execPath, ['--check', path.join(ROOT, f.from)], { encoding: 'utf8', windowsHide: true });
      if (r.status !== 0) problems.push(f.from + ': ' + String(r.stderr || '').trim().split('\n').slice(-1)[0]);
    }
  }
  for (const f of m.files) if (f.for && !targets.has(f.for)) problems.push('manifest: ' + f.to + ' belongs to a file that is not listed');
  return { m, problems };
}

// Every version of a template that this repo ever held. Without git (a downloaded copy) there is no history.
function history(from) {
  const set = new Set();
  if (!ownGit()) return set;
  const log = git(['log', '--raw', '--no-abbrev', '--no-renames', '--diff-filter=AM', '--format=', '--', from]);
  for (const line of log ? log.toString('utf8').split('\n') : []) {
    const id = (line.match(/^:\d+ \d+ [0-9a-f]+ ([0-9a-f]+) /) || [])[1];
    const blob = id && git(['cat-file', 'blob', id]);
    if (blob) set.add(hash(normal(blob)));
  }
  return set;
}

function examine(m, record) {
  for (const f of m.files) {
    const dst = path.join(CLAUDE, f.to);
    f.dst = dst;
    if (!fs.existsSync(dst)) { f.state = 'missing'; continue; }
    if (!fs.statSync(dst).isFile()) { f.state = 'edited'; continue; }
    const h = hash(normal(fs.readFileSync(dst)));
    if (h === f.hash) f.state = 'current';
    else if ((record.files || {})[f.to] === h || ((m.olderVersions || {})[f.to] || []).includes(h) || history(f.from).has(h)) f.state = 'older';
    else f.state = 'edited';
  }
}

function plan(m) {
  const byTarget = new Map(m.files.map((f) => [f.to, f]));
  for (const f of m.files) {
    const owner = f.for && byTarget.get(f.for);
    f.action = 'none';
    if (f.kind === 'test' && !has('with-tests')) { f.action = 'skip'; continue; }
    if (f.state === 'missing') {
      if (!has('only-existing')) f.action = 'install';
      else f.action = owner && ['current', 'older'].includes(owner.state) ? 'install' : 'skip';
    } else if (f.state === 'older') {
      // With --only-existing, a script moves together with its command: not when that command was edited here.
      if (has('only-missing')) f.action = 'keep';
      else f.action = has('only-existing') && owner && owner.state === 'edited' ? 'keep' : 'update';
    } else if (f.state === 'edited') {
      f.action = has('only-missing') ? 'keep' : has('force') && !has('only-existing') ? 'replace' : 'edited';
    }
  }
}

function writeAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp-' + process.pid;
  try { fs.writeFileSync(tmp, data); fs.renameSync(tmp, file); } catch (e) { try { fs.rmSync(tmp, { force: true }); } catch (e2) { /* nothing was written */ } throw e; }
}

// All or nothing: every replaced file is backed up first, read back after writing, and put back if anything fails.
function apply(m, record, commit) {
  const todo = m.files.filter((f) => ['install', 'update', 'replace'].includes(f.action));
  const d = new Date();
  const two = (n) => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}-${process.pid}`;
  const backupDir = path.join(path.resolve(val('backup-dir') || path.join(CLAUDE, 'backups', 'recall-reflect')), stamp);
  const undo = [];
  let backedUp = 0;
  const before = fs.existsSync(RECORD) ? fs.readFileSync(RECORD) : null;
  try {
    for (const f of todo) {
      const old = fs.existsSync(f.dst) ? fs.readFileSync(f.dst) : null;
      if (old) {
        const b = path.join(backupDir, f.to);
        fs.mkdirSync(path.dirname(b), { recursive: true });
        fs.writeFileSync(b, old);
        if (!fs.readFileSync(b).equals(old)) throw new Error('the backup of ' + f.to + ' is not identical');
        backedUp++;
      }
      undo.unshift({ f, old });
      writeAtomic(f.dst, f.text);
      if (fs.readFileSync(f.dst, 'utf8') !== f.text) throw new Error(f.to + ' did not read back as written');
    }
    const files = { ...(record.files || {}) };
    for (const f of m.files) if (todo.includes(f) || f.state === 'current') files[f.to] = f.hash;
    const next = JSON.stringify({ version: m.version, commit, files }, null, 2) + '\n';
    if (todo.length || m.files.some((f) => f.state === 'current')) if (!before || before.toString('utf8') !== next) writeAtomic(RECORD, next);
  } catch (e) {
    const stuck = [];
    for (const { f, old } of undo) { try { if (old) writeAtomic(f.dst, old); else fs.rmSync(f.dst, { force: true }); } catch (e2) { stuck.push(f.to); } }
    try { if (before) writeAtomic(RECORD, before); else fs.rmSync(RECORD, { force: true }); } catch (e2) { stuck.push('recall-reflect.json'); }
    return { error: e.message, stuck, backup: backedUp ? backupDir : null };
  }
  return { backup: backedUp ? backupDir : null };
}

function runTests(m) {
  for (const f of m.files.filter((x) => x.kind === 'test')) {
    const r = spawnSync(process.execPath, [path.join(ROOT, f.from)], { encoding: 'utf8', windowsHide: true, timeout: 120000 });
    if (r.status !== 0) return f.from + ': ' + `${r.stdout || ''}${r.stderr || ''}`.trim().split('\n').slice(-2).join(' | ');
  }
  return null;
}

function finish(code, report) {
  if (has('json')) console.log(JSON.stringify(report));
  else {
    if (report.error) console.log('ERROR ' + report.error);
    for (const p of report.problems || []) console.log('ERROR ' + p);
    for (const f of report.files || []) if (f.action !== 'skip' && (f.action !== 'none' || has('check'))) console.log(`${f.action === 'edited' ? 'EDITED HERE' : has('check') ? f.state.toUpperCase() : f.action}  ${f.to}`);
    if ((report.files || []).some((f) => f.action === 'edited')) {
      console.log('\nA copy marked EDITED HERE was changed directly, so it was not replaced. Move what was changed to its place:');
      console.log(`  something personal   -> ${path.join(CLAUDE, 'BURN_PERSONAL.md')} (for /load: LOAD_PERSONAL.md)`);
      console.log(`  a general improvement -> the file under ${path.join(ROOT, 'templates')}`);
      console.log('Then run this again with --force. It keeps a backup of the edited copy.');
    }
    if (report.backup) console.log('replaced files are kept in ' + report.backup);
    console.log(`${code === 0 ? 'OK' : code === 1 ? 'NEEDS ATTENTION' : 'FAILED'} recall-reflect ${report.version || '?'}`);
  }
  process.exitCode = code;
}

function main() {
  for (let i = 0; i < argv.length; i++) {
    const n = argv[i].replace(/^--/, '');
    if (argv[i].startsWith('--') && VALUES.includes(n) && argv[i + 1] && !argv[i + 1].startsWith('--')) i++;
    else if (!argv[i].startsWith('--') || !FLAGS.includes(n)) return finish(2, { ok: false, error: 'not an option, or its value is missing: ' + argv[i] });
  }
  if (has('only-missing') && has('only-existing')) return finish(2, { ok: false, error: '--only-missing and --only-existing cannot go together' });
  const { m, problems } = loadManifest();
  if (problems.length) return finish(2, { ok: false, error: 'this copy of the repo is not valid, nothing was changed', problems, version: m && m.version });
  if (has('verify')) { const t = runTests(m); return finish(t ? 2 : 0, { ok: !t, error: t || undefined, version: m.version }); }

  const head = ownGit() ? git(['rev-parse', 'HEAD']) : null;
  const commit = head ? head.toString('utf8').trim() : null;
  const record = readJson(RECORD, {});
  examine(m, record);
  plan(m);
  const list = () => m.files.map((f) => ({ to: f.to, kind: f.kind, state: f.state, action: f.action, hash: f.hash }));
  const base = { version: m.version, previous: record.version || null, commit };
  if (has('check')) {
    const off = m.files.some((f) => !['none', 'skip', 'keep'].includes(f.action));
    return finish(off ? 1 : 0, { ok: !off, ...base, files: list() });
  }
  const done = apply(m, record, commit);
  if (done.error) return finish(2, { ok: false, ...base, error: `${done.error}. ${done.stuck.length ? 'COULD NOT PUT BACK: ' + done.stuck.join(', ') : 'Every file is back as it was.'}`, backup: done.backup });
  const edited = m.files.some((f) => f.action === 'edited');
  return finish(edited ? 1 : 0, { ok: true, ...base, files: list(), backup: done.backup });
}

main();
