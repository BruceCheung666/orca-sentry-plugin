// Offline check of the screenshots already on disk against the catalog limits and the manifest. No Orca needed.
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { checkImages } from './limits.mjs';

/**
 * root: the plugin folder, outDir: where the PNGs live, scenarios: the scenario list.
 * → { problems, notes, rows } — problems fail the check, notes are only printed.
 */
export async function checkExisting({ root, outDir, scenarios }) {
  const names = (await readdir(outDir).catch(() => [])).filter((n) => n.endsWith('.png')).sort();
  const files = await Promise.all(names.map(async (name) => ({ name, bytes: await readFile(join(outDir, name)) })));
  const { problems, rows } = checkImages(files);
  const notes = [];

  for (const s of scenarios) {
    if (!names.includes(s.out)) {
      problems.push(`${s.out}: scenario "${s.name}" has no file yet (run node tools/screenshots.mjs)`);
    }
  }
  const outs = new Set(scenarios.map((s) => s.out));
  const manifest = JSON.parse(await readFile(join(root, 'orca-plugin.json'), 'utf8'));
  for (const shot of manifest.screenshots ?? []) {
    const file = shot.path.split('/').pop();
    if (!names.includes(file)) {
      problems.push(`${shot.path}: listed in orca-plugin.json but missing in ${outDir}`);
    } else if (!outs.has(file)) {
      notes.push(`${shot.path}: in the manifest, but no scenario makes it (it cannot be regenerated)`);
    }
  }
  for (const name of names) {
    if (!(manifest.screenshots ?? []).some((shot) => shot.path.endsWith(`/${name}`))) {
      notes.push(`${name}: in the folder, but not listed in orca-plugin.json`);
    }
  }
  return { problems, notes, rows };
}
