/**
 * The season calendar, read from formula1.com and kept as a last-good copy.
 *
 * Two rules protect everyone who builds on it:
 *   1. A race is identified by its formula1.com slug. Its round number is only
 *      its place in the current calendar and can change mid-season.
 *   2. A refresh either produces a complete calendar or changes nothing. A race
 *      whose page cannot be read keeps its last-good entry, so one failed
 *      request can never renumber the races after it.
 */
const fs = require('fs');
const path = require('path');
const { SEASON } = require('../config/season');
const { SITE_ORIGIN } = require('../config/endpoints');
const { trackFor } = require('./tracks');
const archive = require('../f1timing/archive');
const { DATA_DIR, loadKV, saveKV, writeFileAtomic } = require('../f1timing/persistence');
const { normalizeName } = require('../f1timing/resultQuality');

const cacheKey  = season => `calendar_${season}_dynamic`;
const cacheFile = season => path.join(DATA_DIR, `${cacheKey(season)}.json`);
const SEASON_URL = `${SITE_ORIGIN}/en/racing/${SEASON}`;
const MIN_RACES = 15;
const DAY_MS = 24 * 60 * 60 * 1000;
const RESCHEDULE_WINDOW_MS = 14 * DAY_MS;

let calendar = [];
let lastRefresh = null;
let liveSessionInfo = null; // what the live feed currently shows
let omitted = []; // races linked by F1 that have never had a published schedule

const clone = value => JSON.parse(JSON.stringify(value));

function isValidCalendar(races) {
  return Array.isArray(races)
    && races.length >= MIN_RACES
    && races.every(r => r?.round && r.name && r.slug && r.sessions?.race);
}

// ── Parsing ──────────────────────────────────────────────────────────────────

/** F1's archive gives local times plus a separate offset. */
function toOffsetIso(startDate, gmtOffset) {
  if (!startDate) return null;
  let text = String(startDate);
  if (!/[zZ]$|[+-]\d\d:\d\d$/.test(text)) {
    const offset = String(gmtOffset || '00:00:00');
    const [hh = '00', mm = '00'] = offset.replace(/^[+-]/, '').split(':');
    text += `${offset.startsWith('-') ? '-' : '+'}${hh.padStart(2, '0')}:${mm.padStart(2, '0')}`;
  }
  const parsed = new Date(text);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

function sessionKey(session) {
  const name = String(session?.Name || '').toLowerCase();
  const type = String(session?.Type || '').toLowerCase();
  const number = Number(session?.Number || 0);

  if (name.includes('sprint qualifying') || name.includes('sprint shootout')) return 'sprint_qualifying';
  if (name.includes('sprint')) return 'sprint';
  if (name.includes('qualifying') || type === 'qualifying') return 'qualifying';
  for (const n of [1, 2, 3]) {
    if (name.includes(`practice ${n}`) || (type === 'practice' && number === n)) return `fp${n}`;
  }
  if (name.includes('race') || type === 'race') return 'race';
  return null;
}

function raceNameFromSubEvents(subEvents) {
  for (const { name } of subEvents) {
    const parts = String(name || '').split(' - ');
    if (parts.length > 1 && /grand prix/i.test(parts[1])) return parts.slice(1).join(' - ').trim();
  }
  return null;
}

function cleanRaceName(name) {
  return String(name || '').replace(/^FORMULA 1\s+/i, '').replace(new RegExp(`\\s+${SEASON}$`), '').trim();
}

function extractEvent(html) {
  const blocks = String(html || '').matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi);
  for (const [, json] of blocks) {
    try {
      const event = [].concat(JSON.parse(json)).find(item => Array.isArray(item?.subEvent));
      if (event) return event;
    } catch { /* not this block */ }
  }
  return null;
}

/** Add circuit facts. Known tracks win over the page, which repeats the race name as the place. */
function withTrack(race, season = SEASON) {
  const facts = trackFor(race.slug);
  if (!facts) return { country_code: null, lat: null, lon: null, ...race, season };
  return { ...race, ...clone(facts), season };
}

class PartialPageError extends Error {}

/** A race from its page, or null when the page has no race time published. */
function parseRacePage(slug, html) {
  const event = extractEvent(html);
  const subEvents = event?.subEvent || [];
  const sessions = {};
  for (const subEvent of subEvents) {
    const key = sessionKey({ Name: String(subEvent?.name || '').split(' - ')[0] });
    const iso = toOffsetIso(subEvent?.startDate, null);
    if (key && iso) sessions[key] = iso;
  }
  if (!sessions.race) return null;
  // Every weekend has Qualifying, and a Sprint always has its own Qualifying.
  // Picks lock on these times, so a page without them is not a schedule.
  if (!sessions.qualifying || Boolean(sessions.sprint) !== Boolean(sessions.sprint_qualifying)) {
    throw new PartialPageError('the page lists only part of the weekend');
  }

  const place = event.location || {};
  return {
    slug,
    name: raceNameFromSubEvents(subEvents) || cleanRaceName(event.name || slug),
    hasSprint: Boolean(sessions.sprint || sessions.sprint_qualifying),
    date: sessions.race,
    circuit: place.name || null,
    country: place.address ? String(place.address).split(',').pop().trim() : null,
    city: place.name || null,
    track: null,
    sessions,
  };
}

// ── Fetching ─────────────────────────────────────────────────────────────────

async function fetchHtml(url) {
  const response = await fetch(url, {
    headers: { 'user-agent': 'Mozilla/5.0 (compatible; f1-live-api calendar refresh)' },
    signal: AbortSignal.timeout(20000),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.text();
}

async function fetchSeasonSlugs() {
  const html = await fetchHtml(SEASON_URL);
  const links = html.matchAll(new RegExp(`/en/racing/${SEASON}/([a-z0-9-]+)`, 'g'));
  const slugs = [...new Set([...links].map(m => m[1]))].filter(slug => !/^(pre-season|testing)/.test(slug));
  if (slugs.length < MIN_RACES) throw new Error(`F1.com season page listed only ${slugs.length} races`);
  return slugs;
}

async function buildCalendar() {
  const slugs = await fetchSeasonSlugs();
  const lastGood = new Map(calendar.map(r => [r.slug, r]));
  const races = [];
  const unscheduled = [];

  for (const slug of slugs) {
    const known = lastGood.get(slug);
    let race;
    try {
      race = parseRacePage(slug, await fetchHtml(`${SEASON_URL}/${slug}`));
    } catch (e) {
      if (!known && e instanceof PartialPageError) race = null; // the same as no schedule yet
      else if (!known) throw new Error(`Calendar refresh abandoned: ${slug} could not be read (${e.message}) and has no last-good entry`);
      else console.warn(`[CAL] ${slug} could not be read (${e.message}); keeping its last-good entry`);
    }
    if (race === null && !known) {
      console.warn(`[CAL] ${slug} has no published race time yet; left out of the calendar`);
      unscheduled.push(slug);
      continue;
    }
    // Archive identifiers come from other sources and survive a page refresh.
    const { apiRound, timingMeetingKey } = known || {};
    races.push(race ? { ...race, ...(apiRound && { apiRound }), ...(timingMeetingKey && { timingMeetingKey }) } : known);
  }

  // A race that has been run stays in the season even if F1 unlinks its page.
  for (const known of calendar) {
    if (slugs.includes(known.slug)) continue;
    if (new Date(known.sessions.race) < new Date()) races.push(known);
    else console.warn(`[CAL] ${known.slug} is no longer listed by F1.com and was removed`);
  }

  races.sort((a, b) => new Date(a.sessions.race) - new Date(b.sessions.race));
  const result = races.map((race, i) => ({ round: i + 1, ...withTrack(race), round: i + 1 }));
  if (!isValidCalendar(result)) throw new Error('F1.com did not produce a valid season calendar');
  return { races: result, unscheduled };
}

// ── Lookup ───────────────────────────────────────────────────────────────────

/** First and last moment that can belong to a race weekend, with room for local-time dates. */
function weekendWindow(race) {
  const times = Object.values(race.sessions || {}).map(t => Date.parse(t)).filter(Number.isFinite);
  return { from: Math.min(...times) - 1.5 * DAY_MS, to: Date.parse(race.sessions.race) + 1.5 * DAY_MS };
}

/** The race whose weekend contains a date. Dates identify an event; names and numbers change. */
function findRaceByDate(date, races = calendar) {
  const text = String(date || '');
  const at = Date.parse(/[zZ]$|[+-]\d\d:\d\d$/.test(text) ? text : `${text}Z`);
  if (!Number.isFinite(at)) return null;
  const centre = race => Math.abs(Date.parse(race.sessions.race) - at);
  return races
    .filter(race => { const w = weekendWindow(race); return at >= w.from && at <= w.to; })
    .sort((a, b) => centre(a) - centre(b))[0] || null;
}

const findRaceBySlug = slug => calendar.find(r => r.slug === slug) || null;

/**
 * The race an F1 meeting belongs to. A name alone is not enough: until the first
 * session of a new season, the live feed still shows the last race of the old
 * one, and most races keep their name. A named race must also be close in time.
 */
function findRaceForMeeting(meeting, startDate) {
  const at = Date.parse(toOffsetIso(startDate, null));
  const isNear = race => Math.abs(Date.parse(race.sessions.race) - at) <= RESCHEDULE_WINDOW_MS;
  return findRaceByDate(startDate)
    || calendar.find(r => normalizeName(r.name) === normalizeName(meeting?.Name) && isNear(r))
    || null;
}

// ── Other sources ────────────────────────────────────────────────────────────

function applyMeeting(race, meeting) {
  const number = Number(meeting?.Number || 0);
  if (!number || race.apiRound === number) return false;
  race.apiRound = number;
  race.timingMeetingKey = meeting.Key || race.timingMeetingKey || null;
  return true;
}

/** Fill gaps from the archive index: F1's own meeting numbers and missing session times. */
function mergeSessionsFromIndex(index) {
  let updated = 0;
  for (const meeting of index?.Meetings || []) {
    if (!/grand prix/i.test(meeting?.Name || '')) continue;
    const sessions = meeting.Sessions || [];
    const race = findRaceForMeeting(meeting, sessions[sessions.length - 1]?.StartDate);
    if (!race) continue;
    if (applyMeeting(race, meeting)) updated++;
    for (const session of sessions) {
      const key = sessionKey(session);
      const iso = toOffsetIso(session.StartDate, session.GmtOffset);
      if (key && iso && !race.sessions[key]) { race.sessions[key] = iso; updated++; }
    }
  }
  return updated;
}

/** The live feed is the best source for the session it is showing. */
function applySessionInfo(sessionInfo) {
  const race = findRaceForMeeting(sessionInfo?.Meeting, sessionInfo?.StartDate);
  const key = sessionKey(sessionInfo);
  const iso = toOffsetIso(sessionInfo?.StartDate, sessionInfo?.GmtOffset);
  if (!race || !key || !iso) return false;

  let changed = applyMeeting(race, sessionInfo.Meeting);
  // A postponed session keeps its old time in the feed until it starts.
  const waiting = !sessionInfo.SessionStatus || sessionInfo.SessionStatus === 'Inactive';
  const postponed = waiting && Date.parse(race.sessions[key]) > Date.parse(iso);
  if (!postponed && Date.parse(race.sessions[key]) !== Date.parse(iso)) {
    race.sessions[key] = iso;
    if (key === 'race') race.date = iso;
    changed = true;
    console.log(`[CAL] Updated ${race.name} ${key} from live SessionInfo`);
  }
  if (changed) saveCache();
  return changed;
}

function hookSessionInfo(state) {
  state.on('topic:SessionInfo', () => {
    liveSessionInfo = state.sessionInfo;
    applySessionInfo(liveSessionInfo);
  });
}

// ── Cache ────────────────────────────────────────────────────────────────────

async function saveCache() {
  const payload = { calendar, last_refresh: lastRefresh };
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    writeFileAtomic(cacheFile(SEASON), JSON.stringify(payload, null, 2));
    await saveKV(cacheKey(SEASON), payload);
  } catch (e) {
    console.warn('[CAL] Failed to save calendar cache:', e.message);
  }
}

/** Last-good copy of any season's calendar, from Turso or disk, or null. */
async function readCache(season) {
  const sources = [
    ['Turso', () => loadKV(cacheKey(season))],
    ['disk',  () => (fs.existsSync(cacheFile(season)) ? fs.readFileSync(cacheFile(season), 'utf8') : null)],
  ];
  for (const [source, read] of sources) {
    try {
      const text = await read();
      const parsed = text ? JSON.parse(text) : null;
      if (parsed && isValidCalendar(parsed.calendar)) {
        return { races: parsed.calendar.map(race => withTrack(race, season)), refreshed: parsed.last_refresh || null, source };
      }
    } catch (e) {
      console.warn(`[CAL] Failed to load ${season} calendar from ${source}:`, e.message);
    }
  }
  return null;
}

const pastSeasons = new Map();

/** The races of a season. Earlier seasons are read from their saved calendar. */
async function getSeasonRaces(season = SEASON) {
  if (season === SEASON) return getCalendar();
  if (!pastSeasons.has(season)) pastSeasons.set(season, (await readCache(season))?.races || []);
  return pastSeasons.get(season);
}

// ── Public operations ────────────────────────────────────────────────────────

let refreshing = null;

async function doRefresh() {
  const { races, unscheduled } = await buildCalendar();
  calendar = races;
  omitted = unscheduled;

  let gapFills = 0;
  try {
    gapFills = mergeSessionsFromIndex(await archive.fetchJSON(`${SEASON}/Index.json`, {
      caller: 'calendar',
      headers: { 'user-agent': 'f1-live-api calendar refresh' },
    }));
  } catch (e) {
    console.warn('[CAL] F1 archive index unavailable:', e.message);
  }
  lastRefresh = new Date().toISOString();
  applySessionInfo(liveSessionInfo); // the page may still show the old time
  await saveCache();
  console.log(`[CAL] Refreshed ${SEASON} calendar (${calendar.length} races, ${gapFills} archive updates)`);
  return getCalendar();
}

/** Concurrent callers share one refresh. */
function refresh() {
  refreshing ||= doRefresh().finally(() => { refreshing = null; });
  return refreshing;
}

/** Load the last-good calendar. Fast and local, so the live feed never waits for formula1.com. */
async function init() {
  const cached = await readCache(SEASON);
  if (cached) {
    calendar = cached.races;
    lastRefresh = cached.refreshed;
    console.log(`[CAL] Loaded last-good calendar from ${cached.source}`);
  }
  return getCalendar();
}

const getCalendar = () => clone(calendar);
const getLastRefresh = () => lastRefresh;
const getOmitted = () => [...omitted];

/** Test seam. */
function _setCalendar(races) { calendar = clone(races); omitted = []; }

module.exports = {
  init, refresh, hookSessionInfo, applySessionInfo, mergeSessionsFromIndex,
  getCalendar, getSeasonRaces, getLastRefresh, getOmitted, findRaceByDate, findRaceBySlug,
  MIN_RACES, _setCalendar,
};
