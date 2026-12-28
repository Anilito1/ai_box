#!/usr/bin/env node
// Contrôle de fraîcheur de la doc : CLAUDE.md, README.md et docs/*.md.
// Erreurs : chemin du dépôt cité en backticks introuvable, symbole `nom()` absent des sources.
// Données personnelles, dans tout le dépôt (il est public) : dossier personnel au nom d'une vraie personne, e-mail réel.
// Doc de conception (statut proposition) : exemptée, ses fichiers prévus n'existent pas encore.
// `--check-docs` : à lancer avant de livrer ; CI : .github/workflows/check-docs.yml.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const DOCS = ["CLAUDE.md", "README.md", ...readdirSync("docs").filter((f) => f.endsWith(".md")).map((f) => `docs/${f}`)];
// Docs de conception : statut proposition, citent des fichiers prévus (voir leur en-tête « Statut : proposition »).
const DESIGN_DOCS = new Set(["docs/design-multi-providers.md"]);
// Chemins et symboles cités qui vivent hors du dépôt (Claude Code, SDK, fixtures d'exemple).
const externalPaths = new Set(["scripts/ui-fixtures/", "outputs/sample-report.md"]);
const externalSymbols = new Set(["query", "h"]); // SDK Claude Agent, helper de tests DOM

let tracked = [];
try {
  tracked = execFileSync("git", ["ls-files", "-co", "--exclude-standard"], { encoding: "utf8", maxBuffer: 1 << 26, stdio: ["ignore", "pipe", "ignore"] }).split("\n").filter(Boolean);
} catch { /* hors dépôt git (fixture de test) : parcours du disque */ }
if (!tracked.length) {
  const walk = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]));
  for (const dir of ["src", "scripts", "docs"]) if (existsSync(dir)) tracked.push(...walk(dir));
  tracked.push(...["CLAUDE.md", "README.md"].filter(existsSync));
}
const trackedSet = new Set(tracked);
const exists = (p) => trackedSet.has(p) || tracked.some((t) => t.startsWith(p.replace(/\/$/, "") + "/")) || existsSync(p);

const errors = [];
const symbols = new Map();
const roots = /^(?:src|scripts|docs|assets|native|server|\.github)\//;

for (const file of DOCS) {
  if (DESIGN_DOCS.has(file)) continue;
  const text = readFileSync(file, "utf8").replace(/\r\n/g, "\n");
  for (const [i, line] of text.split("\n").entries()) {
    const dead = (ref) => errors.push(`${file}:${i + 1} → référence morte : ${ref}`);
    for (const [, ref] of line.matchAll(/`([^`\n]+)`/g)) {
      if (/[*<>…{}$ ]|\.\.\.|^~|^\/|^https?:|^MCP:/.test(ref)) continue;
      const path = ref.replace(/:\d+(?:-\d+)?$/, "").replace(/^\.\//, "").replace(/\/$/, "");
      if (roots.test(path) && !externalPaths.has(ref) && !externalPaths.has(path + "/") && !exists(path)) dead(ref);
      const call = ref.match(/^([a-zA-Z_]\w*)\((?:\w+(?:, *\w+)*)?\)$/);
      if (call && !externalSymbols.has(call[1])) {
        if (!symbols.has(call[1])) symbols.set(call[1], []);
        const list = symbols.get(call[1]);
        if (!list.some((c) => c.file === file && c.line === i + 1)) list.push({ file, line: i + 1, ref, dead });
      }
    }
  }
}

if (symbols.size) {
  const sources = tracked.filter((p) => /^(?:src|scripts)\/.*\.(?:[cm]?[jt]sx?|mjs|cjs)$/.test(p) && !p.startsWith("scripts/check-docs") && !p.includes("/vendor/"));
  const names = new RegExp(`\\b(?:${[...symbols.keys()].join("|")})\\b`, "g");
  const found = new Set();
  for (const p of sources) {
    if (!existsSync(p) || !statSync(p).isFile()) continue;
    for (const name of new Set(readFileSync(p, "utf8").match(names) || [])) found.add(name);
  }
  for (const list of symbols.values()) for (const c of list) if (!found.has(c.ref.match(/^([a-zA-Z_]\w*)/)[1])) c.dead(c.ref);
}

// Noms et domaines d'exemple. Un vrai nom n'entre pas ici : ce fichier est public lui aussi.
const EXAMPLE_USERS = /^(?:[a-z]|me|you|user|username|demo|test|someone|runner|public|name|nom|first\.last-name)$/i;
const EXAMPLE_HOSTS = /(?:^|\.)(?:example|test|invalid|localhost|example\.(?:com|org|net)|users\.noreply\.github\.com)$/i;
const HOME = /(?<![\w.])(?:\/home\/|\/Users\/|[A-Za-z]:[\\/]+Users[\\/]+)([A-Za-z0-9_][\w.-]*)/g;
const EMAIL = /(?<![\w.%+-])([\w.%+-]+)@((?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,})(?![\w-])/g;
for (const file of tracked) {
  if (/(?:^|\/)(?:package-lock\.json|vendor\/)/.test(file) || !existsSync(file) || !statSync(file).isFile()) continue;
  const text = readFileSync(file, "utf8");
  if (text.includes("\0")) continue; // binaire
  for (const [i, line] of text.split("\n").entries()) {
    const personal = (what, value) => errors.push(`${file}:${i + 1} → ${what} : ${value}`);
    for (const m of line.matchAll(HOME)) if (!EXAMPLE_USERS.test(m[1].replace(/[.-]+$/, ""))) personal("dossier personnel", m[0]);
    for (const m of line.matchAll(EMAIL)) {
      const [address, user, host] = m;
      // `git@hôte`, un identifiant dans une URL (`https://nom:clé@hôte`), une unité systemd (`user@1000.service`).
      if (user === "git" || user === "noreply" || /:\/\/[^\s/]*$/.test(line.slice(0, m.index)) || host.endsWith(".service")) continue;
      if (!EXAMPLE_HOSTS.test(host)) personal("e-mail", address);
    }
  }
}

for (const e of [...new Set(errors)]) console.error(e);
console.log(errors.length ? `\n${new Set(errors).size} problème(s)` : `Docs OK : ${DOCS.length} fichiers`);
process.exit(errors.length ? 1 : 0);
