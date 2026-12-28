import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

test("doc freshness: dead path and dead symbol are errors, existing ones pass", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "hubdocs-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const write = (rel, data) => { mkdirSync(join(cwd, rel.split("/").slice(0, -1).join("/") || "."), { recursive: true }); writeFileSync(join(cwd, rel), data); };
  const run = () => spawnSync(process.execPath, [resolve("scripts/check-docs.mjs")], { cwd, encoding: "utf8" });
  write("docs/ok.md", "`src/main/demo.ts` `demoFn()` `https://example.org/x`");
  write("src/main/demo.ts", "export function demoFn() {}");
  write("CLAUDE.md", "# demo");
  write("README.md", "# demo");
  assert.equal(run().status, 0);
  write("docs/bad.md", "`src/main/absent.ts` `absentFn()`");
  const r = run();
  assert.equal(r.status, 1);
  assert.match(r.stderr, /docs\/bad\.md:1 → référence morte : src\/main\/absent\.ts/);
  assert.match(r.stderr, /docs\/bad\.md:1 → référence morte : absentFn\(\)/);
});

test("personal data: a real home folder and a real e-mail are errors anywhere, examples pass", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "hubdocs-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const write = (rel, data) => { mkdirSync(join(cwd, rel.split("/").slice(0, -1).join("/") || "."), { recursive: true }); writeFileSync(join(cwd, rel), data); };
  const run = () => spawnSync(process.execPath, [resolve("scripts/check-docs.mjs")], { cwd, encoding: "utf8" });
  write("docs/ok.md", "# demo");
  write("CLAUDE.md", "# demo");
  write("README.md", "git@github.com:a/b.git https://user:pw@db.host.com/x user@1000.service");
  write("src/ok.ts", "// /home/me/x /Users/demo/y C:\\\\Users\\\\u\\\\z https://x.io/home/page ana@example.com 1+a@users.noreply.github.com");
  assert.equal(run().status, 0, run().stderr);
  // Put together here, so that this file passes its own check.
  const [name, at] = ["jdupont", "@"];
  write("src/bad.ts", `// /home/${name}/x\n// /Users/${name}\n// C:\\\\Users\\\\${name}\\\\z\n// ${name}${at}mail.fr`);
  const r = run();
  assert.equal(r.status, 1);
  for (const line of [1, 2, 3]) assert.match(r.stderr, new RegExp(`src/bad\\.ts:${line} → dossier personnel`));
  assert.match(r.stderr, /src\/bad\.ts:4 → e-mail/);
});
