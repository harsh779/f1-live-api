const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { parseSeason } = require('../src/config/season');

test('the season comes from one setting and bad values stop the start', () => {
  assert.equal(parseSeason(undefined), 2026);
  assert.equal(parseSeason('2027'), 2027);
  assert.throws(() => parseSeason('next'), /four digit year/);
});

test('no other source file decides the year', () => {
  const root = path.join(__dirname, '..', 'src');
  const offenders = fs.readdirSync(root, { recursive: true })
    .filter(f => f.endsWith('.js') && !['config/season.js', 'data/tracks.js'].includes(f.split(path.sep).join('/')))
    .filter(f => fs.readFileSync(path.join(root, f), 'utf8').split('\n')
      .some(line => /\b202\d\b/.test(line.replace(/\/\/.*$|^\s*\/?\*.*$/, ''))));
  assert.deepEqual(offenders, []);
});
