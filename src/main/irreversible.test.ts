import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { irreversible } from './irreversible';

// On Windows, `/home/me` is on the current drive: the home folder is given as the system writes it.
const home = resolve('/home/me');
/** A path as a bash line writes it on Windows too: unquoted, a backslash would be an escape. */
const sh = (path: string) => path.replaceAll('\\', '/');
const at = (command: string, cwd = '/home/me/Desktop/app') => irreversible(command, { cwd, home });

test('the root, the home folder and the Desktop are never deleted whole', () => {
  for (const c of ['rm -rf /', 'rm -rf /*', 'sudo rm -fr --no-preserve-root /', 'cd / && rm -r -f *', 'sudo -u root rm -rf /']) assert.equal(at(c), 'root', c);
  for (const c of ['rm -rf ~', 'rm -rf ~/', 'rm -rf "$HOME"', 'rm -rf ${HOME}/*', 'rm --recursive /home/me', 'rm -rf /home', 'cd; rm -rf *', 'rm -rf ../..', 'find ~ -delete', 'D=~; rm -rf "$D"']) {
    // On a Mac /home is a link: without a trailing slash, rm takes the link alone, which the rule lets through on purpose.
    if (c !== 'rm -rf /home' || process.platform !== 'darwin') assert.equal(at(c), 'home', c);
  }
  for (const c of ['rm -rf ~/Desktop', 'rm -rf ~/Desktop/*', 'rm -rf ..', 'echo ok; rm -rf "$HOME/Desktop/"', "bash -c 'rm -rf ~/Desktop'", 'x=$(rm -rf ~/Desktop)', 'eval "rm -rf ~/Desktop"', 'if true; then rm -rf ~/Desktop; fi', 'D=~/Desktop\nrm -rf $D', 'timeout 5 rm -rf ~/Desktop', 'cat <<E > a\nx\nE\nrm -rf ~/Desktop', 'rm -rf -- ~/Desktop'])
    assert.equal(at(c), 'desktop', c);
});

test('a disk is never formatted or written over, the machine never turned off', () => {
  for (const c of ['mkfs.ext4 /dev/sda1', 'sudo mkfs -t ext4 /dev/nvme0n1p2', 'dd if=a.iso of=/dev/sdb bs=4M', 'cat a.img > /dev/sda', 'wipefs -a /dev/sda', 'cat a | sudo tee /dev/sda', 'blkdiscard /dev/nvme0n1', 'parted /dev/sda mklabel gpt']) assert.equal(at(c), 'disk', c);
  for (const c of ['shutdown -h now', 'sudo poweroff', 'systemctl reboot', 'npm test && sudo systemctl -i poweroff', 'init 0', '/sbin/reboot']) assert.equal(at(c), 'power', c);
});

test('a deletion is seen inside a substitution, a wrapper, a find, after a sum or an unknown folder', () => {
  for (const c of ['echo $((1<<3))\nrm -rf ~', '(( x << 2 ))\nrm -rf ~', 'echo "$(rm -rf ~)"', 'x=`rm -rf ~`', 'sudo --user root rm -rf ~', 'timeout --signal KILL 5 rm -rf ~', 'find ~ -exec rm -rf {} +', 'find ~ -mindepth 1 -maxdepth 1 -exec rm -rf {} \\;', 'cd "$X" && bash -c "rm -rf ~"', 'git commit -m "$(cat <<\'E\'\nit\'s (done\nE\n)" && rm -rf ~', 'cd ~ && rm -rf "$PWD"', 'rm -rf "${HOME:?}"', 'find -L ~ -delete', 'cd ~; rm -rf "$(pwd)"'])
    assert.equal(at(c), 'home', c);
  assert.equal(at('cp a.img /dev/sda 2>/dev/null'), 'disk');
});

test('PowerShell: the same folders, disks and power', () => {
  const ps = (command: string) => irreversible(command, { cwd: '/home/me/Desktop/app', home, powershell: true });
  assert.equal(ps('Remove-Item -Recurse -Force $HOME'), 'home');
  assert.equal(ps('Remove-Item ~/Desktop -Recurse'), 'desktop');
  assert.equal(ps('Format-Volume -DriveLetter D'), 'disk');
  assert.equal(ps('Stop-Computer -Force'), 'power');
  assert.equal(ps('Remove-Item -Recurse ./dist'), null);
});

test('in doubt, a command goes through', () => {
  for (const c of [
    'rm -rf node_modules dist', 'rm -rf ./*', 'rm ~/Desktop/a.txt', 'rm -rf ~/Desktop/old-export', 'rm -rf "$UNKNOWN"', 'rm -rf $UNKNOWN/*', 'rm -rf /tmp/x', 'rm -rf $AIBOX_SCRATCH_DIR/src',
    'git commit -m "never rm -rf ~"', 'echo rm -rf /', "grep -n 'rm -rf /' a.sh", '# rm -rf ~', "cat > a.sh <<'E'\nrm -rf ~\nshutdown now\nE", "python3 - <<'E'\nrm -rf /\nE\necho done",
    'dd if=/dev/zero of=disk.img bs=1M count=1', 'mkfs.ext4 disk.img', 'echo x > /dev/null 2>&1', 'cat /dev/sda1 | head -c 1', 'parted -l', 'shutdown -c', 'systemctl status', 'systemctl --user restart app', 'ssh host sudo reboot', 'last reboot',
    "find ~/Desktop -name '*.tmp' -delete", 'for D in a b; do rm -rf "$D"; done', 'D=~; for D in a; do rm -rf $D; done', '(cd ~ && ls); rm -rf *', 'cd "$X" && rm -rf *', 'rm -rf ~/Desktop/{a,b}', 'rmdir ~/Desktop', 'gh workflow run ci.yml --ref main',
    'case $1 in\n halt|poweroff) echo;;\nesac', 'case "$x" in (reboot) echo;; esac', '[[ $x =~ (reboot|halt) ]] && echo', 'export HOME=$(mktemp -d); rm -rf ~', 'HOME=/tmp/h; rm -rf ~', 'rm -rf /etc/passwd/x', `rm -rf ${'x'.repeat(300)}`, `echo "${'$("'.repeat(20000)}`,
    'export HOME=$(mktemp -d)\nnpm i\nrm -rf "$HOME"', 'D=~; D=$(mktemp -d); rm -rf "$D"', 'case "$1" in\n reboot) echo a;;\nesac', 'reboot() { echo; }', 'L=(a rm -rf ~)', 'rm -rf dist > ~', 'git commit -m "$(cat <<\'E\'\nrm -rf ~ isn\'t run\nE\n)"',
  ]) assert.equal(at(c), null, c);
});

test('a whole repo or its .git is kept; its folders, a worktree and a throwaway clone may go', (t) => {
  // Not under /tmp, where a clone is a throwaway one.
  const dir = mkdtempSync(join(process.cwd(), 'dist-guard-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const repo = join(dir, 'group', 'app');
  mkdirSync(join(repo, '.git', 'rebase-merge'), { recursive: true });
  mkdirSync(join(repo, 'src'));
  mkdirSync(join(dir, 'tree'));
  writeFileSync(join(dir, 'tree', '.git'), 'gitdir: elsewhere');
  symlinkSync(repo, join(dir, 'link'));
  const clone = join(dir, '.aibox', 'scratch', 'w', 'clone');
  mkdirSync(join(clone, '.git'), { recursive: true });
  const run = (command: string, cwd = dir) => irreversible(command, { cwd, home });
  assert.equal(run('rm -rf group/app'), 'repo');
  assert.equal(run('rm -rf group'), 'repo');
  assert.equal(run('rm -rf .git', repo), 'git');
  assert.equal(run('rm -rf .git/*', repo), 'git');
  assert.equal(run('rm -rf {*,.*}', repo), 'repo');
  assert.equal(run('rm -rf * .*', repo), 'repo');
  assert.equal(run('rm -rf group/*'), 'repo');
  assert.equal(run('rm -rf "$PWD"', repo), 'repo');
  assert.equal(run('rm -rf link/'), 'repo');
  assert.equal(run(`cd ${sh(repo)} && rm -rf * .git`), 'git');
  for (const c of [`rm -rf ${sh(repo)}/src`, `rm -rf ${sh(repo)}/.git/rebase-merge`, 'rm -rf tree', 'rm -rf tree/.git', 'rm -rf link', `rm -rf ${sh(clone)}`, 'rm -rf missing', 'rm -f group/app/.git/index.lock']) assert.equal(run(c), null, c);
});

test('the home folder is the real one by default', () => {
  assert.equal(irreversible('rm -rf ~', { cwd: '/' }), 'home');
  assert.equal(irreversible(`rm -rf ${sh(homedir())}`, { cwd: '/' }), 'home');
});
