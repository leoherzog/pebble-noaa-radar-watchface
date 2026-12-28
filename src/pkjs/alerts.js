/**
 * NWS active alerts, for the face and for the plugin in the same pbw. index.js
 * requires this file for its alert slots. package.json also names it as the
 * plugin script, which the Pebble app runs on its own, with no module system,
 * to serve `weather/alert` to any app. Strict ES5, for index.js's legacy pkjs
 * runtime.
 */

// ---------------------------------------------------------------------------
// Shared with index.js
// ---------------------------------------------------------------------------

// api.weather.gov answers an empty User-Agent with a 403.
var USER_AGENT = 'pebble-noaa-radar/1.0 (github.com/leoherzog)';

// Alerts for a "lat,lon" point, future onsets included.
function alertsUrl(point) {
  return 'https://api.weather.gov/alerts/active?point=' + point +
         '&status=actual';
}

// True for the answer to a point outside NWS coverage, which is not a failure.
function outOfBounds(status, obj) {
  return status === 400 && !!obj &&
         JSON.stringify(obj).indexOf('out of bounds') >= 0;
}

// Epoch seconds of a date string, or 0 when it is absent or does not parse.
function parseEpochSec(s) {
  if (!s) return 0;
  var ms = Date.parse(s);
  return isNaN(ms) ? 0 : Math.floor(ms / 1000);
}

var SEVERITY = { Extreme: 4, Severe: 3, Moderate: 2, Minor: 1 };
var URGENCY = { Immediate: 3, Expected: 2, Future: 1 };

// A feature as {e: event, sv, ur: ranks, on: onset, ex: expiry}. index.js
// persists this shape as wx_alerts. `ex` is when the text goes stale, so
// `expires` comes before `ends`.
function fromFeature(ft) {
  var p = ft.properties || {};
  return {
    e:  p.event || '',
    sv: SEVERITY[p.severity] || 0,
    ur: URGENCY[p.urgency] || 0,
    on: parseEpochSec(p.onset),
    ex: parseEpochSec(p.expires) || parseEpochSec(p.ends)
  };
}

// Ranking key (first difference wins): severity, urgency, earliest onset.
function rank(a, b) {
  if (a.sv !== b.sv) return b.sv - a.sv;
  if (a.ur !== b.ur) return b.ur - a.ur;
  return (a.on || 0) - (b.on || 0);
}

if (typeof module !== 'undefined') {
  module.exports = {
    USER_AGENT:    USER_AGENT,
    alertsUrl:     alertsUrl,
    outOfBounds:   outOfBounds,
    parseEpochSec: parseEpochSec,
    fromFeature:   fromFeature,
    rank:          rank
  };
}

// ---------------------------------------------------------------------------
// The plugin: weather/alert, one instance per alert and place, in the order of
// the user's weather locations and then by rank(). Complications address an
// instance by position, so the order is part of the contract.
//
// Each request runs in a fresh session with 20 s to answer and no timers. The
// session shares localStorage with the face, so nothing here writes to it.
// ---------------------------------------------------------------------------

// The refresh interval package.json suggests to the app.
var VALID_MS = 300 * 1000;

function textShapes(s) {
  return { shortText: { text: s }, longText: { text: s } };
}

// The user's weather locations. A host without readSource, as the emulator's
// is, gets the current position alone.
function readPlaces() {
  if (typeof Pebble.readSource !== 'function') {
    return Promise.resolve([{ instanceId: 'current' }]);
  }
  return Pebble.readSource({ category: 'preferences', item: 'weather_location' })
    .then(function (env) { return env.instances || []; });
}

// The place's "lat,lon", rounded as the face rounds its own. The app's
// current-location entry carries no coordinates.
function pointOf(place) {
  var p = place.properties || {};
  if (p.latitude && p.longitude) {
    return Promise.resolve(p.latitude.numericValue.value.toFixed(2) + ',' +
                           p.longitude.numericValue.value.toFixed(2));
  }
  return new Promise(function (resolve, reject) {
    navigator.geolocation.getCurrentPosition(function (pos) {
      resolve(pos.coords.latitude.toFixed(2) + ',' +
              pos.coords.longitude.toFixed(2));
    }, reject, { timeout: 10000, maximumAge: 600000 });
  });
}

function alertInstance(ft, place) {
  var p = ft.properties || {};
  var props = {
    name:     textShapes(p.event || 'Weather Alert'),
    severity: textShapes(p.severity || 'Unknown')
  };
  var onset = parseEpochSec(p.onset);
  // The hazard's end, not fromFeature's `ex`: `expires` can fall before onset.
  var end = parseEpochSec(p.ends) || parseEpochSec(p.expires);
  if (onset) props.starts_at = { timestamp: { value: onset } };
  if (end) props.ends_at = { timestamp: { value: end } };
  if (place.properties && place.properties.name) {
    props.location = textShapes(place.properties.name.shortText.text);
  }
  return { instanceId: place.instanceId + ':' + (p.id || ft.id),
           properties: props };
}

// The place's alerts as instances, best first. Rejects when NWS does not answer.
function alertsAt(place) {
  return pointOf(place).then(function (point) {
    return fetch(alertsUrl(point), {
      headers: { 'Accept': 'application/geo+json', 'User-Agent': USER_AGENT }
    });
  }).then(function (res) {
    return res.json().then(function (obj) {
      if (outOfBounds(res.status, obj)) return [];
      if (res.status !== 200 || !obj || !obj.features) {
        throw new Error('api.weather.gov answered ' + res.status);
      }
      return obj.features.map(function (ft) {
        return { a: fromFeature(ft), ft: ft };
      }).sort(function (x, y) {
        return rank(x.a, y.a);
      }).map(function (x) {
        return alertInstance(x.ft, place);
      });
    });
  });
}

if (typeof Pebble !== 'undefined' &&
    typeof Pebble.registerSourceHandler === 'function') {
  Pebble.registerSourceHandler(function (request, respond) {
    if (request.category !== 'weather' || request.item !== 'alert') {
      respond.error('PLUGIN_UNAVAILABLE');
      return;
    }
    var failure = null;
    readPlaces().then(function (places) {
      return Promise.all(places.map(function (place) {
        return alertsAt(place).then(null, function (e) {
          console.log('Alerts failed for ' + place.instanceId + ': ' +
                      ((e && e.message) || e));
          failure = e || new Error('no answer');
          return [];
        });
      }));
    }).then(function (lists) {
      var all = [].concat.apply([], lists);
      // An empty list says no place has an alert, so every place must have
      // answered. Alerts found elsewhere still go out.
      if (!all.length && failure) throw failure;
      respond.data({ validUntilMs: Date.now() + VALID_MS, instances: all });
    }).then(null, function (e) {
      respond.error((typeof e.code === 'string' && e.code) || 'UNKNOWN',
                    String(e.message || e));
    });
  });
}
