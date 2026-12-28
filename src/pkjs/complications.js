/**
 * The Pebble app's complications as slot text: reads the user's picks out of
 * preferences/complications, groups them by source, and turns a reading's
 * shapes into a string the watch can draw. Pure and node-requirable: no Pebble
 * APIs, storage or clock; index.js owns the subscriptions. Strict ES5, for the
 * legacy pkjs runtime.
 */

var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
              'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// ---------------------------------------------------------------------------
// Picks
// ---------------------------------------------------------------------------

function textOf(shapes) {
  var s = shapes && (shapes.shortText || shapes.longText);
  return (s && typeof s.text === 'string') ? s.text : '';
}

// Pick n (0-4) as {category, item, property, index}, or null for an empty slot.
// Matched on instanceId, the slot number the Pebble app shows: the list leaves
// empty slots out, so its positions shift.
function pickAt(picks, n) {
  for (var i = 0; picks && i < picks.length; i++) {
    var p = picks[i].properties;
    if (picks[i].instanceId !== String(n) || !p) continue;
    var idx = p.index && p.index.numericValue && p.index.numericValue.value;
    var pick = { category: textOf(p.category), item: textOf(p.item),
                 property: textOf(p.property), index: Math.floor(idx) || 0 };
    return (pick.category && pick.item && pick.property) ? pick : null;
  }
  return null;
}

function keyOf(pick) {
  return pick.category + '/' + pick.item;
}

// The sources behind the picks in `slots` (0-4), keyed "category/item", each
// {category, item, properties, limit}: one subscription covers every pick from
// a source, because a plugin starts cold for each subscriber.
function sourcesFor(picks, slots) {
  var out = {};
  slots.forEach(function (n) {
    var pick = pickAt(picks, n);
    if (!pick) return;
    var k = keyOf(pick);
    var s = out[k] || (out[k] = { category: pick.category, item: pick.item,
                                  properties: [], limit: 1 });
    if (s.properties.indexOf(pick.property) < 0) s.properties.push(pick.property);
    s.limit = Math.max(s.limit, pick.index + 1);
  });
  return out;
}

// "battery_level" or "batteryLevel" as "battery level", the Pebble app's wording.
// Letters, digits and spaces only: Clay pastes its config into the page's
// script through String.replace, so a `$` or a tag in a plugin's name would
// break the settings page.
function words(name) {
  return name.replace(/([a-z0-9])([A-Z])/g, '$1 $2')
             .replace(/[^A-Za-z0-9]+/g, ' ').trim().toLowerCase();
}

function capital(s) { return s.charAt(0).toUpperCase() + s.slice(1); }

function ordinal(n) {
  var teen = n % 100 >= 11 && n % 100 <= 13;
  return n + ((!teen && { 1: 'st', 2: 'nd', 3: 'rd' }[n % 10]) || 'th');
}

// Complication n's name on the settings page: "Pebble Complication 3: Name
// (Calendar event)". The bare name when the picks are unknown.
function optionLabel(picks, n) {
  var label = 'Pebble Complication ' + (n + 1);
  if (!picks) return label;
  var pick = pickAt(picks, n);
  if (!pick) return label + ': Not set';
  var category = words(pick.category), item = words(pick.item);
  var property = words(pick.property);
  if (!category || !item || !property) return label;
  // "Phone state", not "Phone phone state".
  var source = item.indexOf(category) === 0 ? item : category + ' ' + item;
  return label + ': ' + capital(property) + ' (' + capital(source) +
         (pick.index ? ', ' + ordinal(pick.index + 1) : '') + ')';
}

// ---------------------------------------------------------------------------
// Text
// ---------------------------------------------------------------------------

// Characters the ladder's fonts lack that have a stand-in. An arrow becomes a
// sign, because dropping it would turn a fall into a rise.
var STAND_INS = [
  [/[\u2018\u2019\u201A\u2032]/g, "'"],
  [/[\u201C\u201D\u201E\u2033]/g, '"'],
  [/[\u2010-\u2015\u2212]/g, '-'],
  [/\u2026/g, '...'],
  [/[\u2022\u00B7]/g, '-'],
  [/\u20AC/g, 'EUR '],
  // Spaced, or 5\u00BD would read as 51/2.
  [/\u00BC/g, ' 1/4'], [/\u00BD/g, ' 1/2'], [/\u00BE/g, ' 3/4'],
  [/[\u00B5\u03BC]/g, 'u'],
  [/\u00DF/g, 'ss'], [/\u00E6/g, 'ae'], [/\u00C6/g, 'AE'],
  [/\u00F8/g, 'o'], [/\u00D8/g, 'O'],
  [/[\u2191\u25B2\u25B3\u2B06]/g, '+'],
  [/[\u2193\u25BC\u25BD\u2B07]/g, '-']
];

// Beyond ASCII, the letters and signs in every ladder font's file. Bitham has
// the fewest, and lacks some that PebbleOS basic_latin_codepoints.json lists.
var EXTRA_GLYPHS = '\u00A1\u00A2\u00A3\u00A9\u00AB\u00AE\u00B0\u00BB' +
  '\u00BF\u00C1\u00C3\u00C7\u00C9\u00CD\u00D1\u00D3\u00DA' +
  '\u00E0\u00E1\u00E4\u00E5\u00E7\u00E8\u00E9\u00EC\u00ED\u00F1\u00F2\u00F3' +
  '\u00F6\u00F9\u00FA\u00FC\u00FD';

function drawable(c) {
  return (c >= ' ' && c <= '~') || EXTRA_GLYPHS.indexOf(c) >= 0;
}

// The string in characters every size can draw. An accented letter the fonts
// lack becomes its base letter, a symbol or emoji goes, and a letter with no
// stand-in becomes '?'. Empty when no letter or digit is left.
function clean(s) {
  var t = String(s === null || s === undefined ? '' : s), out = '', i;
  for (i = 0; i < STAND_INS.length; i++) {
    t = t.replace(STAND_INS[i][0], STAND_INS[i][1]);
  }
  t = t.replace(/\s+/g, ' ');
  for (i = 0; i < t.length; i++) {
    var c = t.charAt(i), n = t.charCodeAt(i);
    if (!drawable(c)) {
      var base = c.normalize ? c.normalize('NFD').charAt(0) : c;
      if (drawable(base)) c = base;
      // Combining marks, then punctuation and symbols, surrogate halves, and
      // variation selectors.
      else if ((n >= 0x0300 && n <= 0x036F) || (n >= 0x2000 && n <= 0x2BFF) ||
               (n >= 0xD800 && n <= 0xDFFF) || (n >= 0xFE00 && n <= 0xFE0F) ||
               n < 0xC0) c = '';
      else c = out.slice(-1) === '?' ? '' : '?';
    }
    out += c;
  }
  out = out.replace(/ +/g, ' ').trim();
  return /[0-9A-Za-z\u00C0-\u00FF]/.test(out) ? out : '';
}

// "64%", "72°F", "$12.5", "16 mph".
function withUnit(num, unit) {
  if (!unit) return num;
  if (/^[$\u00A3]$/.test(unit)) return unit + num;
  return num + (/^[%\u00B0]/.test(unit) ? '' : ' ') + unit;
}

// Epoch seconds as a clock time today and tomorrow, else as a date, as the
// watch renders its sun lines.
function timeText(sec, nowSec, h24) {
  var d = new Date(sec * 1000);
  if (isNaN(d.getTime())) return '';
  var day = new Date(nowSec * 1000);
  var tomorrow = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1);
  if (d.toDateString() !== day.toDateString() &&
      d.toDateString() !== tomorrow.toDateString()) {
    return MONTHS[d.getMonth()] + ' ' + d.getDate();
  }
  var h = d.getHours(), m = ('0' + d.getMinutes()).slice(-2);
  return h24 ? ('0' + h).slice(-2) + ':' + m
             : (h % 12 || 12) + ':' + m + (h < 12 ? 'a' : 'p');
}

function isNum(v) { return typeof v === 'number' && isFinite(v); }

// The reading as text for a line of `budget` characters: the longest text that
// fits, then number and unit. A time or on/off reading with no text of its own
// is formatted here. '' when no shape has text, as for an image alone.
// o: {nowSec, h24, abbrev}, abbrev being an optional word shortener.
//
// With nothing short enough, the shortest form goes out whole and the watch's
// ellipsis marks the cut: a cut made here would turn "1,234" into "1,2".
function readingText(shapes, budget, o) {
  if (!shapes) return '';
  var forms = [];
  function add(s) { if (s && forms.indexOf(s) < 0) forms.push(s); }
  var time = (shapes.timestamp && isNum(shapes.timestamp.value))
               ? timeText(shapes.timestamp.value, o.nowSec, o.h24) : '';

  ['longText', 'shortText'].forEach(function (k) {
    var s = shapes[k] ? clean(shapes[k].text) : '';
    // The calendar writes every start in 24-hour form and without its day.
    if (time && /^\d\d?:\d\d$/.test(s)) s = time;
    add(s);
    if (s && o.abbrev) add(o.abbrev(s));
  });
  forms.sort(function (a, b) { return b.length - a.length; });

  var hasText = forms.length > 0;
  var nv = shapes.numericValue;
  if (nv && isNum(nv.value)) {
    var unit = clean(nv.unit) ||
               (/^[%$\u00A3\u00B0]$/.test(nv.unit) ? nv.unit : '');
    // The number can be in another unit than the text, which follows the
    // user's, and a narrower line must not switch units.
    if (!hasText || !unit || forms[0].indexOf(unit) >= 0) {
      add(withUnit(String(Math.round(nv.value * 100) / 100), unit));
      add(withUnit(String(Math.round(nv.value)), unit));
      if (!hasText) add(String(Math.round(nv.value)));
    }
  }
  if (!hasText) {
    add(time);
    if (shapes.boolean) add(shapes.boolean.value ? 'On' : 'Off');
  }

  var best = '';
  for (var i = 0; i < forms.length; i++) {
    if (forms[i].length <= budget) return forms[i];
    if (!best || forms[i].length < best.length) best = forms[i];
  }
  return best;
}

module.exports = {
  textOf:      textOf,
  pickAt:      pickAt,
  keyOf:       keyOf,
  sourcesFor:  sourcesFor,
  optionLabel: optionLabel,
  clean:       clean,
  readingText: readingText
};
