import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathFrom, shellQuestion, storedPath, usualFolders } from './shellPathLogic';

test('the PATH of a former start serves the next one, for the same shell only', () => {
  const kept = JSON.stringify({ shell: '/bin/zsh', path: '/a:/b' });
  assert.equal(storedPath(kept, '/bin/zsh'), '/a:/b');
  assert.equal(storedPath(kept, '/usr/bin/fish'), '', 'the user changed shell: asked again');
  for (const broken of ['', '{', 'null', '[]', '{"shell":"/bin/zsh"}', '{"shell":"/bin/zsh","path":3}']) assert.equal(storedPath(broken, '/bin/zsh'), '', broken);
});

test('the shell order wins, the usual folders come last, each folder once', () => {
  const usual = usualFolders('darwin', '/Users/x');
  assert.equal(pathFrom(['/node'], '/a:/usr/bin', '/usr/bin:/bin', usual), '/node:/a:/usr/bin:/bin:/opt/homebrew/bin:/opt/homebrew/sbin:/usr/local/bin:' + join('/Users/x', '.local', 'bin'));
  assert.equal(pathFrom([], '', '/usr/bin', usualFolders('linux', '/home/x')), '/usr/bin:' + join('/home/x', '.local', 'bin'), 'a shell that did not answer');
});

test('the answer is read among what the startup files print', () => {
  const [command, parse] = shellQuestion();
  assert.match(command, /printf/);
  assert.equal(parse('Welcome!\n__HUB_PATH__/a:/b__HUB_PATH__\nbye'), '/a:/b');
  assert.equal(parse('no answer'), '');
});
