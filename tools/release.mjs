#!/usr/bin/env node
// Release from changesets (.claude/docs/decisions/0002-release-model.md): bump version in
// orca-plugin.json, a section in CHANGELOG.md, removal of the applied .changeset/*.md.
//   node tools/release.mjs [--dry-run] [--root <dir>] [--git]
// Without --git, git is not touched. With --git (ADR 0002, ORC-57): a version commit on the current branch + a local preflight on
// a trial release commit (built panel pages, detached HEAD, discarded): `orca plugin validate --json` must have no errors and no
// warnings, and `orca plugin release-entry` must succeed (see .claude/docs/process/release-checklist.md). No tag here: push is
// manual, only `main`, on the owner's word; CI (tools/release-ci.mjs) checks, builds, tags and publishes the GitHub Release.
import { execFileSync } from 'node:child_process';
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

/** Reads changesets and the manifest, writes nothing. */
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
  // The new section goes before the previous ones: the note under the heading stays on top.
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

export const PAGES = ['panel/sidebar.html', 'panel/tab-built.html'];
export const BUILD = [process.execPath, 'tools/build.mjs'];

const hasWarnings = (v) =>
  Array.isArray(v)
    ? v.some(hasWarnings)
    : v !== null &&
      typeof v === 'object' &&
      Object.entries(v).some(([k, x]) => (k === 'warnings' && x?.length) || hasWarnings(x));

/**
 * Checks `orca plugin validate --json` output: Orca has no strict flag and exits 0 with warnings, so a bad tag
 * (it is indexed by orca.dev, first seen version wins) is stopped here: invalid, any error or any `warnings` is a refusal.
 */
export function assertCleanValidation(stdout) {
  let out;
  try {
    out = JSON.parse(stdout);
  } catch {
    throw new Error('orca plugin validate --json: the output is not JSON');
  }
  const r = out?.result;
  if (out?.ok !== true || r?.valid !== true || r?.errors?.length) {
    throw new Error(`orca plugin validate: the plugin is not valid: ${JSON.stringify(r?.errors ?? out?.error ?? out)}`);
  }
  if (hasWarnings(out)) {
    throw new Error('orca plugin validate reported warnings — fix them before tagging (warnings are errors)');
  }
}

// A check is a command or { cmd, verify }: verify gets stdout and throws to refuse the tag. Any non-zero exit of a check
// (1 error, 2 invalid, 3 approval_required — not expected from `validate`) or a missing `orca` is a refusal too.
const CHECKS = [
  { cmd: ['orca', 'plugin', 'validate', '.', '--json'], verify: assertCleanValidation },
  ['orca', 'plugin', 'release-entry', '.'],
];

export const run = (root, [cmd, ...args]) => {
  try {
    return execFileSync(cmd, args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  } catch (err) {
    // Without stderr the cause (hook, git, orca validate) is lost: execFileSync's message does not include it.
    throw new Error(`${[cmd, ...args].join(' ')}: ${String(err.stderr || err.stdout || err.message).trim()}`);
  }
};
export const git = (root, ...args) => run(root, ['git', ...args]);

/**
 * The release (build) commit on top of the current HEAD, which must be detached: panel pages are not in `main` (ADR 0011),
 * and installing by Git URL takes the commit's files without a build — so the build rides in a separate commit under the tag.
 * Shared by the local preflight and by CI (tools/release-ci.mjs): both must make the same tree. Returns the sha.
 */
export function makeBundleCommit({ root, tag, build = BUILD }) {
  run(root, build);
  git(root, 'add', '-f', '--', ...PAGES);
  git(root, 'commit', '-m', `release: bundle ${tag}`);
  const sha = git(root, 'rev-parse', 'HEAD');
  const files = git(root, 'ls-tree', '-r', '--name-only', 'HEAD').split('\n');
  const missing = PAGES.filter((p) => !files.includes(p));
  if (missing.length) {
    throw new Error(`release commit ${sha} is missing ${missing.join(', ')}`);
  }
  return sha;
}

/**
 * Local preflight (ORC-57): a trial release commit on a detached HEAD + the checks; NO tag — CI tags after green checks.
 * Call with HEAD on the version commit, on a branch. Returns { sha, tag } (tag is the name CI will create); the trial commit
 * is left unreferenced and the branch stays on the version commit.
 */
export function preflightBundle({ root, to, build = BUILD, checks = CHECKS }) {
  const branch = git(root, 'symbolic-ref', '--short', '-q', 'HEAD');
  const tag = `v${to}`;
  git(root, 'switch', '--detach');
  try {
    const sha = makeBundleCommit({ root, tag, build });
    for (const check of checks) {
      const { cmd, verify } = Array.isArray(check) ? { cmd: check } : check;
      const stdout = run(root, cmd);
      verify?.(stdout);
    }
    return { sha, tag };
  } finally {
    git(root, 'switch', branch);
    // The pages were tracked in the trial commit but not on the branch: switch removed them from disk — restore the build for dev.
    run(root, build);
  }
}

/** Apply the release, commit the version, then the preflight (no tag). The tree must be clean and the tag must not exist yet. */
export function releaseGit(plan, { root, ...rest }) {
  if (git(root, 'status', '--porcelain')) {
    throw new Error('working tree is not clean — commit or discard changes before the release');
  }
  git(root, 'symbolic-ref', '-q', 'HEAD');
  const tag = `v${plan.to}`;
  if (git(root, 'tag', '--list', tag)) {
    throw new Error(`tag ${tag} already exists`);
  }
  applyRelease(plan, { root });
  git(root, 'add', '-A', '--', 'orca-plugin.json', 'CHANGELOG.md', '.changeset');
  git(root, 'commit', '-m', `release: ${tag}`);
  return preflightBundle({ root, to: plan.to, ...rest });
}

function parseArgs(argv) {
  const opts = { dryRun: false, git: false, root: process.cwd() };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--dry-run') {
      opts.dryRun = true;
    } else if (argv[i] === '--git') {
      opts.git = true;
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
    console.error('usage: release.mjs [--dry-run] [--git] [--root <dir>]');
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
    } else if (opts.git) {
      const { sha, tag } = releaseGit(plan, { root: opts.root });
      console.log(
        `released ${plan.to}: version commit on the branch, preflight passed on trial release commit ${sha.slice(0, 9)}`,
      );
      console.log(
        `no tag created. Not pushed: git push origin <branch> — only on the owner's word; CI tags ${tag} after green checks`,
      );
    } else {
      applyRelease(plan, { root: opts.root });
      console.log(`released ${plan.to}: orca-plugin.json and CHANGELOG.md updated, changesets removed`);
    }
  } catch (err) {
    console.error(`release failed: ${err.message}`);
    process.exit(1);
  }
}
