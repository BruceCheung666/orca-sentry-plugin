#!/usr/bin/env node
// CI side of the release (ADR 0002, ORC-57): runs on a push to `main` (.github/workflows/release.yml). The local
// `tools/release.mjs --git` makes only the version commit; the tag is made here, after the checks are green, because the orca.dev
// catalog takes the first version it sees under a tag, so a tag pushed before the checks cannot be taken back.
//   node tools/release-ci.mjs plan      prints `action=none|tag|release` (also to $GITHUB_OUTPUT): what is left to do
//   node tools/release-ci.mjs publish   [tag →] build commit on a detached HEAD, annotated tag, push of that one tag, GitHub Release
// Needs the full history and tags (`fetch-depth: 0`): "the tag belongs to this history" is a merge-base check.
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { BUILD, git, makeBundleCommit } from './release.mjs';

const VERSION = /^\d+\.\d+\.\d+$/;

export function readVersion(root) {
  const { version } = JSON.parse(readFileSync(join(root, 'orca-plugin.json'), 'utf8'));
  if (!VERSION.test(version)) {
    throw new Error(`orca-plugin.json: version "${version}" is not X.Y.Z`);
  }
  return version;
}

/** The `## X.Y.Z …` section of CHANGELOG.md up to the next `## ` heading; throws when it is missing or empty. */
export function releaseNotes(changelog, version) {
  const lines = changelog.split(/\r?\n/);
  const start = lines.findIndex((l) => l.startsWith('## ') && l.slice(3).trim().split(/\s+/)[0] === version);
  if (start === -1) {
    throw new Error(`CHANGELOG.md has no section "## ${version}"`);
  }
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => l.startsWith('## '));
  const notes = (end === -1 ? rest : rest.slice(0, end)).join('\n').trim();
  if (!notes) {
    throw new Error(`CHANGELOG.md section "## ${version}" is empty`);
  }
  return `${notes}\n`;
}

/** The commit the tag points to on the remote (peeled for an annotated tag), or null when the remote has no such tag. */
function remoteTagCommit(root, remote, tag) {
  const out = git(root, 'ls-remote', '--tags', remote, `refs/tags/${tag}`, `refs/tags/${tag}^{}`);
  const refs = new Map(
    out
      .split('\n')
      .filter(Boolean)
      .map((l) => l.split(/\s+/).reverse()),
  );
  return refs.get(`refs/tags/${tag}^{}`) ?? refs.get(`refs/tags/${tag}`) ?? null;
}

const ghErr = (err) => String(err.stderr || err.stdout || err.message).trim();

function ghReleaseExists(root, tag) {
  try {
    execFileSync('gh', ['release', 'view', tag], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
    return true;
  } catch (err) {
    if (/release not found/i.test(ghErr(err))) {
      return false;
    }
    throw new Error(`gh release view ${tag}: ${ghErr(err)}`);
  }
}

function ghCreateRelease(root, tag, notes) {
  try {
    // Notes come on stdin (`--notes-file -`), no temp file; --verify-tag: never let gh create the tag itself.
    execFileSync('gh', ['release', 'create', tag, '--verify-tag', '--title', tag, '--notes-file', '-'], {
      cwd: root,
      input: notes,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
  } catch (err) {
    throw new Error(`gh release create ${tag}: ${ghErr(err)}`);
  }
}

/**
 * What is left to do for the manifest version: `tag` (no tag yet: checks → tag → release), `release` (the tag is ours but the
 * GitHub Release is missing — a rerun after a failure), `none`. A tag on a commit outside this history is an error:
 * a tag is never moved or deleted. The remote is the authority, the local refs are not trusted.
 */
export function plan({ root, remote = 'origin', releaseExists = (tag) => ghReleaseExists(root, tag) }) {
  const version = readVersion(root);
  const tag = `v${version}`;
  const commit = remoteTagCommit(root, remote, tag);
  if (!commit) {
    releaseNotes(readFileSync(join(root, 'CHANGELOG.md'), 'utf8'), version);
    return { action: 'tag', version, tag };
  }
  // No `+` in the refspec: a local tag that differs from the remote one is an error, not something to overwrite.
  git(root, 'fetch', '--no-tags', remote, `refs/tags/${tag}:refs/tags/${tag}`);
  let parent;
  try {
    parent = git(root, 'rev-parse', `${commit}^`);
  } catch {
    throw new Error(
      `tag ${tag} exists on ${commit.slice(0, 9)}, which is not a release commit (no parent) — refusing to touch it`,
    );
  }
  try {
    git(root, 'merge-base', '--is-ancestor', parent, 'HEAD');
  } catch {
    throw new Error(
      `tag ${tag} exists on ${commit.slice(0, 9)}, built on ${parent.slice(0, 9)}, which is not in the history of HEAD — refusing to touch it`,
    );
  }
  if (releaseExists(tag)) {
    return { action: 'none', version, tag, commit };
  }
  releaseNotes(readFileSync(join(root, 'CHANGELOG.md'), 'utf8'), version);
  return { action: 'release', version, tag, commit };
}

/**
 * Runs the part of `plan` that is left. The checks (`bun run check:ci`) are the previous job of the workflow: this
 * function must not be reached without them. The identity of the tagger comes from git config (the workflow sets the bot).
 */
export function publish({
  root,
  remote = 'origin',
  build = BUILD,
  releaseExists = (tag) => ghReleaseExists(root, tag),
  createRelease = (tag, notes) => ghCreateRelease(root, tag, notes),
}) {
  // Decided again here, not taken from the earlier job: the remote may have changed between the jobs.
  const todo = plan({ root, remote, releaseExists });
  const { action, tag, version } = todo;
  if (action === 'none') {
    return todo;
  }
  const notes = releaseNotes(readFileSync(join(root, 'CHANGELOG.md'), 'utf8'), version);
  if (action === 'tag') {
    if (git(root, 'status', '--porcelain')) {
      throw new Error('working tree is not clean');
    }
    // The branch (main) stays where it is: the build commit lives on a detached HEAD and is reachable only by the tag.
    git(root, 'switch', '--detach');
    const sha = makeBundleCommit({ root, tag, build });
    git(root, 'tag', '-a', tag, '-m', `Release ${tag}`, sha);
    // One explicit refspec and no force: an existing remote tag makes this fail instead of being overwritten.
    git(root, 'push', remote, `refs/tags/${tag}:refs/tags/${tag}`);
    todo.commit = sha;
  }
  createRelease(tag, notes);
  return todo;
}

function main(argv) {
  const [cmd, ...rest] = argv;
  let root = process.cwd();
  if (rest[0] === '--root' && rest[1]) {
    root = resolve(rest[1]);
  } else if (rest.length) {
    return null;
  }
  if (cmd === 'plan') {
    const { action, tag } = plan({ root });
    console.log(`${tag}: ${action}`);
    if (process.env.GITHUB_OUTPUT) {
      appendFileSync(process.env.GITHUB_OUTPUT, `action=${action}\n`);
    }
  } else if (cmd === 'publish') {
    const { action, tag, commit } = publish({ root });
    console.log(action === 'none' ? `${tag}: nothing to do` : `${tag}: ${action} done at ${commit.slice(0, 9)}`);
  } else {
    return null;
  }
  return true;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (!main(process.argv.slice(2))) {
      console.error('usage: release-ci.mjs plan|publish [--root <dir>]');
      process.exit(2);
    }
  } catch (err) {
    console.error(`release-ci failed: ${err.message}`);
    process.exit(1);
  }
}
