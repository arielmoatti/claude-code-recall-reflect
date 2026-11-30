'use strict';
// Tests for tools/sync.js. A small repo with a real git history is built in a temporary folder, from this repo's
// current files, and every run gets its own stand-in for ~/.claude. Nothing on this computer is touched.
// Usage: node tools/sync.test.js   (exit 1 on any failure)
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const REAL = path.resolve(__dirname, '..');
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'recall-sync-test-'));
const REPO = path.join(T, 'repo');
let failed = 0, passed = 0, homes = 0;
const check = (name, ok, extra) => { if (ok) { passed++; console.log('  ok   ' + name); } else { failed++; console.log('  FAIL ' + name + (extra ? '\n       ' + extra : '')); } };
const write = (f, s) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, s); };
const read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch (e) { return null; } };
const git = (...a) => { const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'core.autocrlf=false', '-C', REPO, ...a], { encoding: 'utf8', windowsHide: true }); if (r.status !== 0) throw new Error('git ' + a.join(' ') + ': ' + r.stderr); return r.stdout.trim(); };
const home = () => { const h = path.join(T, 'home' + ++homes); fs.mkdirSync(h, { recursive: true }); return h; };
function sync(h, ...args) {
  const r = spawnSync(process.execPath, [path.join(REPO, 'tools', 'sync.js'), '--claude-dir', h, ...args], { encoding: 'utf8', windowsHide: true, env: { ...process.env, CLAUDE_CONFIG_DIR: path.join(T, 'never') } });
  return { code: r.status, out: (r.stdout || '') + (r.stderr || '') };
}
const json = (h, ...args) => { const r = sync(h, '--json', ...args); try { return { code: r.code, ...JSON.parse(r.out) }; } catch (e) { return { code: r.code, broken: r.out, files: [] }; } };
const actions = (r) => Object.fromEntries((r.files || []).map((f) => [f.to, f.action]));
const tpl = (f) => path.join(REPO, 'templates', f);
const BURN = 'commands/burn.md', LOAD = 'commands/load.md', CLEAN = 'scripts/burn-clean.js';

try {
  // the repo: an old version of each command (committed), then the current files
  const now = { burn: read(path.join(REAL, 'templates', 'burn.md')).replace(/\r\n/g, '\n'), load: read(path.join(REAL, 'templates', 'load.md')).replace(/\r\n/g, '\n') };
  const old = { burn: now.burn.replace('---', 'AN OLDER RULE\n\n---'), load: now.load.replace('---', 'AN OLDER RULE\n\n---') };
  fs.cpSync(path.join(REAL, 'templates'), path.join(REPO, 'templates'), { recursive: true });
  fs.cpSync(path.join(REAL, 'tools'), path.join(REPO, 'tools'), { recursive: true });
  spawnSync('git', ['init', '-q', '-b', 'main', REPO], { windowsHide: true });
  write(tpl('burn.md'), old.burn); write(tpl('load.md'), old.load);
  git('add', '-A'); git('commit', '-q', '-m', 'old');
  write(tpl('burn.md'), now.burn); write(tpl('load.md'), now.load);
  git('add', '-A'); git('commit', '-q', '-m', 'new');

  console.log('1. this repo is valid');
  const v = spawnSync(process.execPath, [path.join(REAL, 'tools', 'sync.js'), '--verify', '--claude-dir', path.join(T, 'never')], { encoding: 'utf8', windowsHide: true });
  check('--verify passes, with the scripts\' tests', v.status === 0, v.stdout);

  console.log('2. a fresh install, then nothing to do');
  let h = home();
  check('--check on an empty folder finds what is missing and writes nothing', sync(h, '--check').code === 1 && fs.readdirSync(h).length === 0);
  let r = json(h);
  check('everything is installed, without the test files', r.code === 0 && read(path.join(h, BURN)) === now.burn && read(path.join(h, LOAD)) === now.load && fs.existsSync(path.join(h, CLEAN)) && !fs.existsSync(path.join(h, 'scripts', 'burn-scripts.test.js')), JSON.stringify(r));
  check('no backup of files that did not exist', r.backup === null && !fs.existsSync(path.join(h, 'backups')));
  check('--check is clean', sync(h, '--check').code === 0);
  const rec = read(path.join(h, 'recall-reflect.json'));
  r = json(h);
  check('a second run changes nothing', r.code === 0 && Object.values(actions(r)).every((a) => a === 'none' || a === 'skip') && read(path.join(h, 'recall-reflect.json')) === rec);
  check('the private files are neither needed nor created', !fs.existsSync(path.join(h, 'BURN_PERSONAL.md')) && !fs.existsSync(path.join(h, 'LOAD_PERSONAL.md')));
  check('--with-tests adds the test files', json(h, '--with-tests').code === 0 && fs.existsSync(path.join(h, 'scripts', 'burn-scripts.test.js')));

  console.log('3. a copy edited directly is reported and never replaced without --force');
  const edited = now.burn + '\nMY OWN RULE\n';
  write(path.join(h, BURN), edited);
  write(path.join(h, 'BURN_PERSONAL.md'), 'private');
  r = sync(h, '--check');
  check('--check exits 1 and names it', r.code === 1 && /EDITED HERE\s+commands\/burn\.md/.test(r.out) && r.out.includes('BURN_PERSONAL.md'), r.out);
  r = sync(h);
  check('a normal run leaves it and says so', r.code === 1 && read(path.join(h, BURN)) === edited && r.out.includes('--force'), r.out);
  r = json(h, '--only-existing', '--force');
  check('--only-existing never replaces it, even with --force', r.code === 1 && read(path.join(h, BURN)) === edited);
  r = json(h, '--force');
  check('--force replaces it and keeps the edited copy', r.code === 0 && read(path.join(h, BURN)) === now.burn && read(path.join(r.backup, BURN)) === edited, JSON.stringify(r));
  check('the private file is untouched', read(path.join(h, 'BURN_PERSONAL.md')) === 'private');

  console.log('4. older versions are updated');
  h = home();
  write(path.join(h, BURN), old.burn.replace(/\n/g, '\r\n'));        // from the git history, with Windows line endings
  write(path.join(h, LOAD), '﻿' + old.load.trimEnd());          // with a BOM and no line at the end
  r = json(h, '--only-existing');
  check('an older version from the history is updated, whatever its line endings', r.code === 0 && read(path.join(h, BURN)) === now.burn && read(path.join(h, LOAD)) === now.load, JSON.stringify(r));
  check('the old files are in the backup', read(path.join(r.backup, BURN)).includes('AN OLDER RULE'));
  check('the scripts that the new /burn uses were added', actions(r)[CLEAN] === 'install' && fs.existsSync(path.join(h, CLEAN)));
  h = home();
  const m = JSON.parse(read(tpl('manifest.json')));
  const crypto = require('crypto');
  const elsewhere = 'A VERSION THAT SHIPPED ELSEWHERE\n';
  m.olderVersions[BURN].push(crypto.createHash('sha256').update(elsewhere.trimEnd()).digest('hex'));
  write(tpl('manifest.json'), JSON.stringify(m, null, 2));
  write(path.join(h, BURN), elsewhere);
  check('a version listed in olderVersions is updated', json(h, '--only-existing').code === 0 && read(path.join(h, BURN)) === now.burn);
  git('checkout', '-q', '--', '.');
  h = home();
  write(path.join(h, BURN), 'INSTALLED BY THE TOOL\n');
  write(path.join(h, 'recall-reflect.json'), JSON.stringify({ version: '1.0.0', files: { [BURN]: crypto.createHash('sha256').update('INSTALLED BY THE TOOL').digest('hex') } }));
  r = json(h, '--only-existing');
  check('the version recorded at the last install is updated, and the old version is reported', r.code === 0 && read(path.join(h, BURN)) === now.burn && r.previous === '1.0.0', JSON.stringify(r));

  console.log('5. only-existing and only-missing');
  h = home();
  r = json(h, '--only-existing');
  check('nothing is added to a computer without the commands', r.code === 0 && fs.readdirSync(h).length === 0, JSON.stringify(fs.readdirSync(h)));
  write(path.join(h, LOAD), old.load);
  r = json(h, '--only-existing');
  check('only /load is there: /burn and its scripts are not added', read(path.join(h, LOAD)) === now.load && !fs.existsSync(path.join(h, BURN)) && !fs.existsSync(path.join(h, 'scripts')));
  h = home();
  write(path.join(h, BURN), edited); write(path.join(h, LOAD), old.load);
  r = json(h, '--only-existing');
  check('an edited /burn stays and gets no scripts; /load is still updated', r.code === 1 && read(path.join(h, BURN)) === edited && read(path.join(h, LOAD)) === now.load && !fs.existsSync(path.join(h, 'scripts')), JSON.stringify(r));
  h = home();
  write(path.join(h, BURN), old.burn);
  r = json(h, '--only-missing');
  check('only-missing keeps every existing file and adds the rest', r.code === 0 && read(path.join(h, BURN)) === old.burn && read(path.join(h, LOAD)) === now.load && fs.existsSync(path.join(h, CLEAN)));

  console.log('6. without git: an unpacked copy');
  const ZIP = path.join(T, 'unpacked');
  fs.cpSync(path.join(REPO, 'templates'), path.join(ZIP, 'templates'), { recursive: true });
  fs.cpSync(path.join(REPO, 'tools'), path.join(ZIP, 'tools'), { recursive: true });
  h = home();
  let p = spawnSync(process.execPath, [path.join(ZIP, 'tools', 'sync.js'), '--claude-dir', h, '--only-missing', '--json'], { encoding: 'utf8', windowsHide: true });
  check('it installs', p.status === 0 && read(path.join(h, BURN)) === now.burn, p.stdout + p.stderr);
  const INSIDE = path.join(REPO, 'vendor', 'copy');
  fs.cpSync(ZIP, INSIDE, { recursive: true });
  h = home();
  p = spawnSync(process.execPath, [path.join(INSIDE, 'tools', 'sync.js'), '--claude-dir', h, '--json'], { encoding: 'utf8', windowsHide: true });
  check('a copy inside another repo does not take that repo\'s commit', p.status === 0 && JSON.parse(p.stdout).commit === null, p.stdout + p.stderr);
  fs.rmSync(path.join(REPO, 'vendor'), { recursive: true, force: true });

  console.log('7. a failure in the middle puts everything back');
  h = home();
  write(path.join(h, BURN), old.burn); write(path.join(h, LOAD), old.load);
  write(path.join(h, 'scripts'), 'a file where the folder should be');    // the commands are written first, then this fails
  r = json(h);
  check('exit 2, and both commands are back as they were', r.code === 2 && /back as it was/.test(r.error || '') && read(path.join(h, BURN)) === old.burn && read(path.join(h, LOAD)) === old.load, JSON.stringify(r));
  check('nothing else is left behind', !fs.existsSync(path.join(h, 'recall-reflect.json')) && fs.readdirSync(path.join(h, 'commands')).sort().join() === 'burn.md,load.md', fs.readdirSync(path.join(h, 'commands')).join());

  console.log('8. a broken source changes nothing');
  const bad = (name, change) => {
    h = home(); write(path.join(h, BURN), old.burn);
    change();
    const x = json(h);
    check(name, x.code === 2 && read(path.join(h, BURN)) === old.burn && fs.readdirSync(h).length === 1, JSON.stringify(x).slice(0, 300));
    git('checkout', '-q', '--', '.');
  };
  const edit = (fn) => { const x = JSON.parse(read(tpl('manifest.json'))); fn(x); write(tpl('manifest.json'), JSON.stringify(x)); };
  bad('a manifest that is not JSON', () => write(tpl('manifest.json'), '{ broken'));
  bad('a target outside the allowed files', () => edit((x) => { x.files[0].to = 'settings.json'; }));
  bad('a target that climbs out of the folder', () => edit((x) => { x.files[2].to = 'scripts/../settings.js'; }));
  bad('a source that climbs out of the repo', () => edit((x) => { x.files[0].from = 'templates/../../secret.md'; }));
  bad('an empty command', () => write(tpl('burn.md'), ''));
  bad('a command whose first line is not its description', () => write(tpl('burn.md'), '# title\n' + now.burn));
  bad('a script that does not parse', () => write(tpl('scripts/burn-clean.js'), 'const x = ;\n' + '// filler\n'.repeat(40)));
  write(tpl('scripts/burn-scripts.test.js'), 'process.exit(1);\n' + '// filler\n'.repeat(40));
  check('--verify fails when a test fails', sync(home(), '--verify').code === 2);
  git('checkout', '-q', '--', '.');
  check('an unknown option is refused', sync(home(), '--chek').code === 2);
  check('an option without its value is refused', spawnSync(process.execPath, [path.join(REPO, 'tools', 'sync.js'), '--claude-dir'], { windowsHide: true, env: { ...process.env, CLAUDE_CONFIG_DIR: path.join(T, 'never') } }).status === 2 && !fs.existsSync(path.join(T, 'never')));
} catch (e) {
  failed++;
  console.log('  CRASH ' + (e.stack || e));
} finally {
  fs.rmSync(T, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
