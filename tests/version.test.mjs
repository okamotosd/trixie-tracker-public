// The VERSION file and the number shown in the footer (site/theme.js) must match.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const file = readFileSync(new URL('../VERSION', import.meta.url), 'utf8').trim();
const theme = readFileSync(new URL('../site/theme.js', import.meta.url), 'utf8');
const shown = (theme.match(/const VERSION="([^"]+)";/) || [])[1];

test('VERSION is a plain x.y.z number', () => assert.match(file, /^\d+\.\d+\.\d+$/));
test('footer version in theme.js matches the VERSION file', () => assert.equal(shown, file));
