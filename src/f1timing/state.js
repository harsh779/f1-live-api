const { EventEmitter } = require('events');
const { deepMerge }    = require('./merge');
const { orderKey, hasFewerLaps } = require('./resultQuality');
const persistence      = require('./persistence');

/** Which state field holds each feed topic. */
const TOPIC_FIELDS = {
  SessionInfo:         'sessionInfo',
  SessionData:         'sessionData',
  DriverList:          'driverList',
  TimingData:          'timingData',
  TimingAppData:       'timingAppData',
  TimingStats:         'timingStats',
  CarData:             'carData',
  Position:            'position',
  WeatherData:         'weatherData',
  TrackStatus:         'trackStatus',
  LapCount:            'lapCount',
  ExtrapolatedClock:   'extrapolatedClock',
  TopThree:            'topThree',
  Heartbeat:           'heartbeat',
  TeamRadio:           'teamRadio',
  RaceControlMessages: 'raceControl',
};

/** Topics that carry a complete sample every time instead of a difference. */
const REPLACED_TOPICS = new Set(['Heartbeat', 'CarData', 'Position']);

/** Topics that can complete a finished session's classification. */
const ARCHIVE_TOPICS = new Set(['SessionInfo', 'TimingData']);

const SNAPSHOT_DELAY_MS = 5000;

class F1State extends EventEmitter {
  constructor() {
    super();
    this.setMaxListeners(200);
    this.reset();
  }

  reset() {
    // Connection + driver identity: persist across sessions within a connection.
    // driverList in particular is NOT re-sent by F1 between sessions of the same
    // weekend unless the socket re-subscribes, so it must not be cleared on a
    // session change - only on a full reset.
    this.connected         = false;
    this.sessionInfo       = {};
    this.driverList        = {};
    this.heartbeat         = {};
    this.connectionDiagnostics = {
      phase: 'idle',
      attempts: 0,
      last_error: null,
      last_error_at: null,
      last_connected_at: null,
      last_disconnected_at: null,
      last_close_code: null,
      last_close_reason: null,
    };
    this._lastUpdate       = null;
    this._savedStatus      = null;

    // Ambient single-value topics. Preserved across a session change (see
    // _resetSessionScopedState); cleared here only on a full reset.
    this.weatherData       = {};
    this.trackStatus       = {};
    this.extrapolatedClock = {};

    // All per-session, per-driver state.
    this._resetSessionScopedState();
  }

  /**
   * Clear the per-driver leaderboard and per-session logs. Invoked on a real
   * session change (a new SessionInfo.Key) so a fresh session never inherits
   * the previous one's positions, gaps, sectors, stints, lap count or
   * race-control / team-radio log via F1's differential (changed-fields-only)
   * updates.
   *
   * Deliberately NOT cleared here: driverList and sessionInfo (identity), and
   * the ambient single-value topics trackStatus / extrapolatedClock /
   * weatherData. F1 delivers those three in the one-time subscribe snapshot and
   * rarely re-broadcasts them (CHANGELOG v3.5), so clearing them without a
   * re-subscribe would leave the track flag and session clock null for the
   * whole new session. A brief carry-over until F1 next sends them is harmless
   * (they are not per-driver) and self-corrects.
   */
  _resetSessionScopedState() {
    this.sessionData   = {};
    this.timingData    = {};
    this.timingAppData = {};
    this.timingStats   = {};
    this.carData       = {};
    this.position      = {};
    this.lapCount      = {};
    this.topThree      = {};
    this.raceControl   = { Messages: [] };
    this.teamRadio     = { Captures: [] };
  }

  markConnectionPhase(phase, details = {}) {
    this.connectionDiagnostics = {
      ...this.connectionDiagnostics,
      phase,
      ...details,
    };
  }

  /**
   * Restore the last known state so data survives restarts. Called by the
   * startup sequence after Turso rehydration, never as a side effect of loading
   * this module: at require time the rehydrated file does not exist yet.
   */
  restore() {
    const saved = persistence.loadLastState();
    if (!saved) return;
    this.sessionInfo       = saved.session       || {};
    this.sessionData       = saved.session_data  || {};
    this.driverList        = saved.drivers       || {};
    this.timingData        = saved.timing        || {};
    this.timingAppData     = saved.timing_app    || {};
    this.timingStats       = saved.timing_stats  || {};
    this.weatherData       = saved.weather       || {};
    this.trackStatus       = saved.track_status  || {};
    this.raceControl       = saved.race_control  || { Messages: [] };
    this.lapCount          = saved.lap_count     || {};
    this.extrapolatedClock = saved.clock         || {};
    this.topThree          = saved.top_three     || {};
    this.teamRadio         = saved.team_radio    || { Captures: [] };
    this._lastUpdate       = saved.last_update   || null;
    console.log('[F1] Restored persisted state from disk');
  }

  /**
   * Apply one differential update from the live feed.
   */
  applyUpdate(topic, data) {
    const field = TOPIC_FIELDS[topic];
    if (field) {
      if (topic === 'SessionInfo') this._resetIfNewSession(data);
      this[field] = REPLACED_TOPICS.has(topic) ? data : deepMerge(this[field], data);
    }
    this._announce(topic, data);
    if (ARCHIVE_TOPICS.has(topic)) this._archiveIfFinished();
  }

  /**
   * Apply the full state F1 sends in reply to Subscribe, on every (re)connect.
   *
   * Each topic is the complete current value, so it replaces what we hold.
   * Merging or appending it would duplicate race control and radio messages.
   * SessionInfo goes first because a new session clears the old timing. The
   * archive decision waits for the last topic, because deciding on SessionInfo
   * alone would archive a finished session before its timing had been applied.
   */
  applySnapshot(topics) {
    const present = Object.entries(topics || {})
      .filter(([, data]) => data && typeof data === 'object' && Object.keys(data).length > 0)
      .sort(([a], [b]) => (b === 'SessionInfo') - (a === 'SessionInfo'));

    for (const [topic, data] of present) {
      const field = TOPIC_FIELDS[topic];
      if (!field) continue;
      if (topic === 'SessionInfo') this._resetIfNewSession(data, { complete: true });
      this[field] = data;
    }
    for (const [topic, data] of present) this._announce(topic, data);
    this._archiveIfFinished({ complete: true });
  }

  /** A changed SessionInfo.Key means F1 rolled to a different session. */
  _resetIfNewSession(info, { complete = false } = {}) {
    const incoming = info?.Key;
    const current  = this.sessionInfo?.Key;
    if (incoming != null && current != null && incoming !== current) {
      this._resetSessionScopedState();
      this._savedStatus = null;
      this._savedLines = null;
      // Timing for the new session may have arrived before this message and was just
      // cleared with the old session's. Only a full snapshot can bring it back.
      if (!complete) this.emit('snapshot:wanted');
    }
  }

  _announce(topic, data) {
    const timestamp = new Date().toISOString();
    this._lastUpdate = timestamp;
    this._schedulePersist();
    this.emit('update', { topic, data, timestamp });
    this.emit(`topic:${topic}`, { data, timestamp });
  }

  /**
   * Archive the session once it is over: on 'Finished' (provisional) and again
   * on 'Finalised'/'Ends' (steward confirmed). A session with no classification
   * yet is left unarchived, so the next timing update tries again.
   *
   * After the final copy F1 may still correct the order, for example for a penalty.
   * Single updates cannot prove that, because the first timing of the next session
   * can arrive before its SessionInfo. So a change only asks F1 for a complete
   * snapshot, and only a snapshot that still shows this session is stored.
   */
  _archiveIfFinished({ complete = false } = {}) {
    const status = this.sessionInfo?.SessionStatus;
    const stage  = status === 'Finalised' || status === 'Ends' ? 'final'
      : status === 'Finished' ? 'provisional' : null;
    if (!stage) return;
    const lines = this.timingData?.Lines;
    if (this._savedStatus === 'final') {
      if (orderKey(lines) === orderKey(this._savedLines)) return;
      if (!complete) return this._requestSnapshot();
      if (hasFewerLaps(lines, this._savedLines)) return;
      console.log('[F1] F1 corrected the classification after the session');
    } else if (this._savedStatus === stage) {
      return;
    }

    const { filename } = persistence.saveSessionResult(this);
    if (!filename) return;
    this._savedStatus = stage;
    this._savedLines = lines;
    this.emit('session:saved', { filename, session: this.sessionInfo });
  }

  _requestSnapshot() {
    if (this._snapshotTimer) return;
    this._snapshotTimer = setTimeout(() => {
      this._snapshotTimer = null;
      this.emit('snapshot:wanted');
    }, SNAPSHOT_DELAY_MS);
    this._snapshotTimer.unref();
  }

  _schedulePersist() {
    if (this._persistTimer) return;
    this._persistTimer = setTimeout(() => this.persistNow(), 30000); // at most every 30s
    this._persistTimer.unref();
  }

  /** Write the current state immediately. Used by the timer and at shutdown. */
  persistNow(options) {
    clearTimeout(this._persistTimer);
    this._persistTimer = null;
    return persistence.saveLastState(this.snapshot(), options);
  }

  snapshot() {
    return {
      connected:    this.connected,
      last_update:  this._lastUpdate,
      session:      this.sessionInfo,
      session_data: this.sessionData,
      drivers:      this.driverList,
      timing:       this.timingData,
      timing_app:   this.timingAppData,
      timing_stats: this.timingStats,
      car_data:     this.carData,
      position:     this.position,
      weather:      this.weatherData,
      track_status: this.trackStatus,
      race_control: this.raceControl,
      team_radio:   this.teamRadio,
      lap_count:    this.lapCount,
      clock:        this.extrapolatedClock,
      top_three:    this.topThree,
    };
  }
}

module.exports = new F1State();
