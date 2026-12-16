#!/usr/bin/env node
// Релиз из changesets (.claude/docs/decisions/0002-release-model.md): бамп version в
// orca-plugin.json, секция в CHANGELOG.md, удаление применённых .changeset/*.md.
//   node tools/release.mjs [--dry-run] [--root <dir>]
// Git (коммит, тег) — за координатором, скрипт его не трогает.
import { existsSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const LEVELS = ['patch', 'minor', 'major'];
const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)([\s\S]*)$/;

function parseChangeset(file, source) {
  const m = FRONTMATTER.exec(source);
  if (!m) {
    throw new Error(`${file}: missing frontmatter ("---\\nlevel: patch|minor|major\\n---")`);
  }
  const level = /^level:\s*(\S+)\s*$/m.exec(m[1])?.[1];
  if (!LEVELS.includes(level)) {
    throw new Error(`${file}: unknown level "${level ?? ''}", expected patch|minor|major`);
  }
  const text = m[2].trim();
  if (!text) {
    throw new Error(`${file}: empty description`);
  }
  return { slug: file.replace(/\.md$/, ''), level, text };
}

function bump(version, level) {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  if (!m) {
    throw new Error(`orca-plugin.json: version "${version}" is not X.Y.Z`);
  }
  const [major, minor, patch] = m.slice(1).map(Number);
  if (level === 'major') {
    return `${major + 1}.0.0`;
  }
  if (level === 'minor') {
    return `${major}.${minor + 1}.0`;
  }
  return `${major}.${minor}.${patch + 1}`;
}

function section(to, date, entries) {
  const bullets = entries.map(({ text }) => `- ${text.split(/\r?\n/).join('\n  ').replace(/^ +$/gm, '')}`);
  return `## ${to} — ${date}\n\n${bullets.join('\n')}\n`;
}

/** Читает changesets и манифест, ничего не пишет. */
export function planRelease({ root, now = new Date() }) {
  const dir = join(root, '.changeset');
  const files = existsSync(dir)
    ? readdirSync(dir)
        .filter((f) => f.endsWith('.md') && f !== 'README.md')
        .sort()
    : [];
  if (!files.length) {
    throw new Error('no changesets in .changeset/');
  }
  const entries = files.map((f) => parseChangeset(f, readFileSync(join(dir, f), 'utf8')));
  const level = LEVELS[Math.max(...entries.map((e) => LEVELS.indexOf(e.level)))];
  const from = JSON.parse(readFileSync(join(root, 'orca-plugin.json'), 'utf8')).version;
  const to = bump(from, level);
  const changelog = section(to, now.toISOString().slice(0, 10), entries);
  return { from, to, level, entries, changelog };
}

export function applyRelease(plan, { root }) {
  const manifestPath = join(root, 'orca-plugin.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  if (manifest.version !== plan.from) {
    throw new Error(`orca-plugin.json version is ${manifest.version}, plan was made for ${plan.from}`);
  }
  manifest.version = plan.to;
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

  const changelogPath = join(root, 'CHANGELOG.md');
  const current = existsSync(changelogPath) ? readFileSync(changelogPath, 'utf8') : '# Changelog\n';
  // Новая секция идёт перед предыдущими: пояснение под заголовком остаётся сверху.
  const first = current.search(/^## /m);
  const next =
    first === -1
      ? `${current.replace(/\n*$/, '\n')}\n${plan.changelog}`
      : `${current.slice(0, first)}${plan.changelog}\n${current.slice(first)}`;
  writeFileSync(changelogPath, next);

  for (const { slug } of plan.entries) {
    unlinkSync(join(root, '.changeset', `${slug}.md`));
  }
}

function parseArgs(argv) {
  const opts = { dryRun: false, root: process.cwd() };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--dry-run') {
      opts.dryRun = true;
    } else if (argv[i] === '--root' && argv[i + 1]) {
      opts.root = resolve(argv[++i]);
    } else {
      return null;
    }
  }
  return opts;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const opts = parseArgs(process.argv.slice(2));
  if (!opts) {
    console.error('usage: release.mjs [--dry-run] [--root <dir>]');
    process.exit(2);
  }
  try {
    const plan = planRelease({ root: opts.root });
    console.log(`release ${plan.from} -> ${plan.to} (${plan.level}), ${plan.entries.length} changeset(s):`);
    for (const e of plan.entries) {
      console.log(`  - ${e.slug} [${e.level}]`);
    }
    console.log(`\nCHANGELOG section:\n\n${plan.changelog}`);
    if (opts.dryRun) {
      console.log('dry run: no files changed');
    } else {
      applyRelease(plan, { root: opts.root });
      console.log(`released ${plan.to}: orca-plugin.json and CHANGELOG.md updated, changesets removed`);
    }
  } catch (err) {
    console.error(`release failed: ${err.message}`);
    process.exit(1);
  }
}
