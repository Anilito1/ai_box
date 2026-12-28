import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { FILE_LIMITS } from '../shared/attachments';
import type { ChatItem, SessionView } from '../shared/types';
import { startApp, type TestApp } from './testApp';

// The master's empty view and the bar at the bottom, in the built app.

let run: TestApp;

before(async () => {
  run = await startApp({ version: 3 });
});
after(() => run?.quit());

test('an example is written in the composer, never sent, and never over what is being written', async () => {
  const { page } = run;
  const input = page.locator('#pane-master .composer-input');
  await run.record('session:send');
  const example = (text: string) => page.locator('.chat-examples .btn', { hasText: text });
  await example('Corrige ce bug').click();
  assert.equal(await input.inputValue(), 'Corrige ce bug : ');
  assert.ok(await input.evaluate((el: HTMLTextAreaElement) => document.activeElement === el && el.selectionStart === el.value.length));
  await example('Explique-moi').click();
  assert.equal(await input.inputValue(), 'Explique-moi ce projet');
  await input.fill('Mon message');
  await example('Prépare une page').click();
  assert.equal(await input.inputValue(), 'Mon message');
  assert.deepEqual(await run.recorded('session:send'), []);
  await input.fill('');
});

test('"to approve" opens the workers that wait, one after the other', async () => {
  const { page } = run;
  const master = await page.evaluate(
    () =>
      new Promise<SessionView>((got) => {
        const { hub } = window as unknown as { hub: { onSnapshot(cb: (s: { sessions: SessionView[] }) => void): void; ready(): void } };
        hub.onSnapshot((s) => got(s.sessions[0]));
        hub.ready();
      }),
  );
  const worker = (name: string, status: SessionView['status']): SessionView => ({ ...master, id: name, name, role: 'worker', status });
  await run.snapshot({ sessions: [master, worker('hub-calme', 'idle'), worker('hub-un', 'attention'), worker('hub-autre', 'busy'), worker('hub-deux', 'attention')] });
  const bar = page.locator('#sb-left .sb-button');
  const shown = () => page.locator('#pane-worker .ph-name').innerText();
  const names: string[] = [];
  for (let i = 0; i < 3; i++) {
    await bar.click();
    names.push(await shown());
  }
  assert.equal(new Set(names.slice(0, 2)).size, 2, names.join());
  assert.equal(names[2], names[0]);
  assert.ok(names.every((n) => /un|deux/.test(n)), names.join());
});

test('a worker that opens beside does not take the master\'s conversation off its end', async () => {
  const { page } = run;
  const words = 'Une phrase qui passe à la ligne quand la place vient à manquer. ';
  const items = Array.from({ length: 240 }, (_, i): ChatItem => (i % 4 === 0 ? { kind: 'user', id: `r${i}`, text: words.repeat(2), images: [] } : { kind: 'assistant', id: `r${i}`, text: `## Étape ${i}\n\n${words.repeat(5)}\n\n- **Point**`, live: false }));
  if (await page.locator('#pane-worker .ph-close').isVisible()) await page.locator('#pane-worker .ph-close').click();
  await run.items('master', items, true);
  await page.waitForTimeout(400);
  await page.locator('#sb-left .sb-button').click();
  await page.waitForTimeout(400);
  const left = await page.locator('#pane-master .chat').evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight);
  assert.ok(left < 2, `${left} px from the end`);
  assert.ok(await page.locator('#pane-master .chat-jump').isHidden());
});

test('a file the message could not carry is refused when added, not once the message is gone', async (t) => {
  const { page } = run;
  const dir = mkdtempSync(join(tmpdir(), 'hub-big-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = (name: string, size: number) => {
    writeFileSync(join(dir, name), '');
    truncateSync(join(dir, name), size);
    return join(dir, name);
  };
  const pick = page.locator('#pane-master input[type=file]').first();
  const chips = page.locator('#pane-master .attach-file');
  await pick.setInputFiles(file('film.mkv', FILE_LIMITS.copyBytes + 1));
  await page.getByText('« film.mkv » est trop lourd').waitFor();
  assert.equal(await chips.count(), 0);
  // Together, two that fit alone weigh too much.
  await pick.setInputFiles([file('a.bin', FILE_LIMITS.copyBytes - 10), file('b.bin', 20)]);
  await page.getByText('« b.bin » est trop lourd').waitFor();
  assert.equal(await chips.count(), 1);
});
