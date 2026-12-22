const fs = require('fs');
const os = require('os');
const path = require('path');

/** Point the API at an empty data folder. Must run before any src module is required. */
function useTempDataDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'f1-live-api-'));
  process.env.DATA_DIR = dir;
  delete process.env.TURSO_DATABASE_URL;
  delete process.env.TURSO_AUTH_TOKEN;
  process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const sessionInfo = (over = {}) => ({
  Key: 100, Name: 'Race', Type: 'Race', StartDate: '2026-12-06T17:00:00', GmtOffset: '04:00:00',
  Path: '2026/2026-12-06_Abu_Dhabi_Grand_Prix/2026-12-06_Race/', SessionStatus: 'Finalised',
  Meeting: { Number: 23, Name: 'Abu Dhabi Grand Prix', Circuit: { ShortName: 'Yas Marina Circuit' } },
  ...over,
});

const timing = (count, over = () => ({})) => ({
  Lines: Object.fromEntries(Array.from({ length: count }, (_, i) =>
    [String(i + 1), { Position: String(i + 1), NumberOfLaps: 58, ...over(i + 1) }])),
});

const driverList = count => Object.fromEntries(Array.from({ length: count }, (_, i) =>
  [String(i + 1), { FirstName: 'Driver', LastName: String(i + 1), FullName: `Driver ${i + 1}`, Tla: `D${i + 1}`, TeamName: 'Team' }]));

const readJSON = file => JSON.parse(fs.readFileSync(file, 'utf8'));

module.exports = { useTempDataDir, sessionInfo, timing, driverList, readJSON };
