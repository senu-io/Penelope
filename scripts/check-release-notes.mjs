// checks .github/release-notes/*.md against write-like-me and oxfords copy rules
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, '..');
const notesDir = path.join(repoRoot, '.github', 'release-notes');

const BANNED_WORDS = [
  'seamless',
  'seamlessly',
  'effortless',
  'effortlessly',
  'unlock',
  'elevate',
  'supercharge',
  'comprehensive',
  'foundational',
  'authoritative',
  'strictly',
  'exclusively',
  'robust',
  'leverages',
  'orchestrates',
];

const EMOJI_RE = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;

if (!fs.existsSync(notesDir)) {
  console.log('No .github/release-notes directory found; nothing to check.');
  process.exit(0);
}

const files = fs
  .readdirSync(notesDir)
  .filter((name) => name.endsWith('.md'))
  .sort();

if (files.length === 0) {
  console.log('No release notes markdown files found.');
  process.exit(0);
}

let failures = 0;

for (const file of files) {
  const fullPath = path.join(notesDir, file);
  const lines = fs.readFileSync(fullPath, 'utf8').split(/\r?\n/);
  let inCodeFence = false;

  lines.forEach((line, idx) => {
    const lineNo = idx + 1;
    if (line.trim().startsWith('```')) {
      inCodeFence = !inCodeFence;
      return;
    }
    if (inCodeFence) {
      return;
    }

    if (line.includes('\u2014')) {
      console.error(`${file}:${lineNo}: em dash found (use a comma, colon, or parentheses instead)`);
      failures += 1;
    }
    if (line.includes('!')) {
      console.error(`${file}:${lineNo}: exclamation mark found (use plain declarative copy)`);
      failures += 1;
    }
    if (EMOJI_RE.test(line)) {
      console.error(`${file}:${lineNo}: emoji character found (avoid emoji as icons)`);
      failures += 1;
    }
    for (const word of BANNED_WORDS) {
      const re = new RegExp(`\\b${word}\\b`, 'i');
      if (re.test(line)) {
        console.error(`${file}:${lineNo}: banned AI buzzword "${word}" found`);
        failures += 1;
      }
    }
  });
}

if (failures > 0) {
  console.error(`Release notes copy check failed with ${failures} issue(s).`);
  process.exit(1);
}

console.log(`Release notes copy check passed (${files.length} file(s), 0 issues).`);
