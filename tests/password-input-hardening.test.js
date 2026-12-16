// Bear Tool — password inputs must opt OUT of Android IME rewriting.
//
// Bug class this locks down (reported 2026-12-16, "password benar tapi unlock
// gagal"): on Android WebView the soft keyboard (Samsung Keyboard especially)
// may autocapitalize or autocorrect a `<input type="password">` unless the
// field says otherwise. The user types the same password they created, the IME
// ships a different string, PBKDF2 derives a different key, and AES-GCM says
// "Wrong password" forever — with no way to see WHY, because password inputs
// render dots. Every non-password input in this repo already carries
// autocomplete/spellcheck opt-outs; the password fields were the exception.
//
// The contract: every `<input type="password">` in shipped source carries
// autocapitalize="off", autocorrect="off" and spellcheck="false".

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');

// Shipped UI sources that can render a password field. index.html included so
// a static field there can never slip past the scan.
const FILES = [
  'js/app.js',
  'js/ui.js',
  'js/discord.js',
  'js/security-center.js',
  'js/walletconnect.js',
  'js/dapp-browser.js',
  'index.html',
];

// A tag runs from `<input` to its closing `>`, and a tag never contains `<`.
// This keeps the match on ONE tag while still tolerating attributes split
// across lines (secEtherscanKey is written that way).
const TAG_RE = /<input[^<]*?type=["']password["'][^<]*?>/g;
const REQUIRED = ['autocapitalize="off"', 'autocorrect="off"', 'spellcheck="false"'];

function passwordTags() {
  const tags = [];
  for (const f of FILES) {
    let src;
    try { src = readFileSync(path.join(root, f), 'utf8'); } catch { continue; }
    for (const m of src.matchAll(TAG_RE)) tags.push({ file: f, tag: m[0] });
  }
  return tags;
}

test('every password input disables IME rewriting', () => {
  const offenders = [];
  for (const { file, tag } of passwordTags()) {
    const id = /id=["']([^"']+)["']/.exec(tag)?.[1] || '(no id)';
    const missing = REQUIRED.filter((attr) => !tag.includes(attr));
    if (missing.length) offenders.push(`${file} → ${id} missing ${missing.join(', ')}`);
  }
  assert.deepEqual(offenders, [],
    'a password field without the IME opt-outs can turn a correct password into a decryption failure');
});

test('the scan sees every password field the UI actually ships', () => {
  // Guard the guard: pin the count. If a future field is added, this fails and
  // forces a decision (add the attributes and bump the number) instead of
  // silently shipping a field the first test never looked at.
  // 2026-12-16: unlockPw, createPw, createPw2, importPw, pwInput, discordToken,
  // secEtherscanKey.
  const tags = passwordTags();
  assert.equal(tags.length, 7, `expected 7 password inputs, found ${tags.length}`);
});

test('the wallet password fields specifically carry the opt-outs', () => {
  // Named individuals, so a rename or a rewrite cannot quietly drop the
  // attributes while keeping the tag count at 7.
  const byId = new Map();
  for (const { tag } of passwordTags()) {
    const id = /id=["']([^"']+)["']/.exec(tag)?.[1];
    if (id) byId.set(id, tag);
  }
  for (const id of ['unlockPw', 'createPw', 'createPw2', 'importPw', 'pwInput']) {
    const tag = byId.get(id);
    assert.ok(tag, `#${id} not found — was the field renamed?`);
    for (const attr of REQUIRED) assert.ok(tag.includes(attr), `#${id} missing ${attr}`);
  }
});
