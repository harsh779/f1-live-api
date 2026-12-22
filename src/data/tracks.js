/**
 * Circuit facts keyed by the race's formula1.com slug, the identifier that stays
 * the same when a race changes name, date or round number. A season's dates and
 * round numbers never belong here: they come from the live calendar.
 */
const TRACKS = {
  'australia': {
    circuit: 'Albert Park Circuit', city: 'Melbourne', country: 'Australia', country_code: 'au',
    lat: -37.8497, lon: 144.9680,
    track: { length_km: 5.278, laps: 58, corners: 14, first_gp: 1996, lap_record: '1:19.813' },
  },
  'china': {
    circuit: 'Shanghai International Circuit', city: 'Shanghai', country: 'China', country_code: 'cn',
    lat: 31.3389, lon: 121.2197,
    track: { length_km: 5.451, laps: 56, corners: 16, first_gp: 2004, lap_record: '1:32.238' },
  },
  'japan': {
    circuit: 'Suzuka International Racing Course', city: 'Suzuka', country: 'Japan', country_code: 'jp',
    lat: 34.8431, lon: 136.5407,
    track: { length_km: 5.807, laps: 53, corners: 18, first_gp: 1987, lap_record: '1:30.983' },
  },
  'bahrain': {
    circuit: 'Bahrain International Circuit', city: 'Sakhir', country: 'Bahrain', country_code: 'bh',
    lat: 26.0325, lon: 50.5106,
    track: { length_km: 5.412, laps: 57, corners: 15, first_gp: 2004, lap_record: '1:31.447' },
  },
  'saudi-arabia': {
    circuit: 'Jeddah Corniche Circuit', city: 'Jeddah', country: 'Saudi Arabia', country_code: 'sa',
    lat: 21.6319, lon: 39.1044,
    track: { length_km: 6.174, laps: 50, corners: 27, first_gp: 2021, lap_record: '1:30.734' },
  },
  'miami': {
    circuit: 'Miami International Autodrome', city: 'Miami', country: 'United States', country_code: 'us',
    lat: 25.9581, lon: -80.2389,
    track: { length_km: 5.412, laps: 57, corners: 19, first_gp: 2022, lap_record: '1:29.708' },
  },
  'canada': {
    circuit: 'Circuit Gilles-Villeneuve', city: 'Montreal', country: 'Canada', country_code: 'ca',
    lat: 45.5017, lon: -73.5228,
    track: { length_km: 4.361, laps: 70, corners: 14, first_gp: 1978, lap_record: '1:13.078' },
  },
  'monaco': {
    circuit: 'Circuit de Monaco', city: 'Monte Carlo', country: 'Monaco', country_code: 'mc',
    lat: 43.7347, lon: 7.4206,
    track: { length_km: 3.337, laps: 78, corners: 19, first_gp: 1950, lap_record: '1:12.909' },
  },
  'barcelona-catalunya': {
    circuit: 'Circuit de Barcelona-Catalunya', city: 'Barcelona', country: 'Spain', country_code: 'es',
    lat: 41.5700, lon: 2.2611,
    track: { length_km: 4.657, laps: 66, corners: 14, first_gp: 1991, lap_record: '1:16.330' },
  },
  'austria': {
    circuit: 'Red Bull Ring', city: 'Spielberg', country: 'Austria', country_code: 'at',
    lat: 47.2197, lon: 14.7647,
    track: { length_km: 4.318, laps: 71, corners: 10, first_gp: 1970, lap_record: '1:05.619' },
  },
  'great-britain': {
    circuit: 'Silverstone Circuit', city: 'Silverstone', country: 'Great Britain', country_code: 'gb',
    lat: 52.0786, lon: -1.0169,
    track: { length_km: 5.891, laps: 52, corners: 18, first_gp: 1950, lap_record: '1:27.097' },
  },
  'belgium': {
    circuit: 'Circuit de Spa-Francorchamps', city: 'Spa', country: 'Belgium', country_code: 'be',
    lat: 50.4372, lon: 5.9714,
    track: { length_km: 7.004, laps: 44, corners: 19, first_gp: 1950, lap_record: '1:46.286' },
  },
  'hungary': {
    circuit: 'Hungaroring', city: 'Budapest', country: 'Hungary', country_code: 'hu',
    lat: 47.5789, lon: 19.2486,
    track: { length_km: 4.381, laps: 70, corners: 14, first_gp: 1986, lap_record: '1:16.627' },
  },
  'netherlands': {
    circuit: 'Circuit Zandvoort', city: 'Zandvoort', country: 'Netherlands', country_code: 'nl',
    lat: 52.3888, lon: 4.5409,
    track: { length_km: 4.259, laps: 72, corners: 14, first_gp: 1952, lap_record: '1:11.097' },
  },
  'italy': {
    circuit: 'Autodromo Nazionale Monza', city: 'Monza', country: 'Italy', country_code: 'it',
    lat: 45.6156, lon: 9.2811,
    track: { length_km: 5.793, laps: 53, corners: 11, first_gp: 1950, lap_record: '1:21.046' },
  },
  'spain': {
    circuit: 'Madrid Street Circuit', city: 'Madrid', country: 'Spain', country_code: 'es',
    lat: 40.4712, lon: -3.6056,
    track: { length_km: 5.474, laps: 52, corners: 20, first_gp: 2026, lap_record: 'TBC' },
  },
  'portugal': {
    circuit: 'Algarve International Circuit', city: 'Portimão', country: 'Portugal', country_code: 'pt',
    lat: 37.2319, lon: -8.6319,
    track: { length_km: 4.653, laps: 66, corners: 15, first_gp: 2020, lap_record: '1:18.750' },
  },
  'turkey': {
    circuit: 'Istanbul Park', city: 'Istanbul', country: 'Türkiye', country_code: 'tr',
    lat: 40.9517, lon: 29.4050,
    track: { length_km: 5.338, laps: 58, corners: 14, first_gp: 2005, lap_record: '1:24.770' },
  },
  'azerbaijan': {
    circuit: 'Baku City Circuit', city: 'Baku', country: 'Azerbaijan', country_code: 'az',
    lat: 40.3725, lon: 49.8533,
    track: { length_km: 6.003, laps: 51, corners: 20, first_gp: 2017, lap_record: '1:43.009' },
  },
  'singapore': {
    circuit: 'Marina Bay Street Circuit', city: 'Singapore', country: 'Singapore', country_code: 'sg',
    lat: 1.2914, lon: 103.8640,
    track: { length_km: 4.940, laps: 62, corners: 19, first_gp: 2008, lap_record: '1:35.867' },
  },
  'united-states': {
    circuit: 'Circuit of the Americas', city: 'Austin', country: 'United States', country_code: 'us',
    lat: 30.1328, lon: -97.6411,
    track: { length_km: 5.513, laps: 56, corners: 20, first_gp: 2012, lap_record: '1:36.169' },
  },
  'mexico': {
    circuit: 'Autodromo Hermanos Rodriguez', city: 'Mexico City', country: 'Mexico', country_code: 'mx',
    lat: 19.4042, lon: -99.0907,
    track: { length_km: 4.304, laps: 71, corners: 17, first_gp: 1963, lap_record: '1:17.774' },
  },
  'brazil': {
    circuit: 'Autodromo Jose Carlos Pace', city: 'São Paulo', country: 'Brazil', country_code: 'br',
    lat: -23.7014, lon: -46.6969,
    track: { length_km: 4.309, laps: 71, corners: 15, first_gp: 1973, lap_record: '1:10.540' },
  },
  'las-vegas': {
    circuit: 'Las Vegas Street Circuit', city: 'Las Vegas', country: 'United States', country_code: 'us',
    lat: 36.1147, lon: -115.1728,
    track: { length_km: 6.201, laps: 50, corners: 17, first_gp: 2023, lap_record: '1:35.119' },
  },
  'qatar': {
    circuit: 'Lusail International Circuit', city: 'Lusail', country: 'Qatar', country_code: 'qa',
    lat: 25.4900, lon: 51.4542,
    track: { length_km: 5.380, laps: 57, corners: 16, first_gp: 2021, lap_record: '1:24.319' },
  },
  'united-arab-emirates': {
    circuit: 'Yas Marina Circuit', city: 'Abu Dhabi', country: 'Abu Dhabi', country_code: 'ae',
    lat: 24.4672, lon: 54.6031,
    track: { length_km: 5.281, laps: 58, corners: 16, first_gp: 2009, lap_record: '1:26.103' },
  },
};

const trackFor = slug => TRACKS[slug] || null;

module.exports = { TRACKS, trackFor };
