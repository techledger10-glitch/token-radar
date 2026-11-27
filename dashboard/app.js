/* Launch Radar — the page reads window.RADAR (data.js) and renders the board, the live set and the method. */
(function () {
  'use strict';

  var R = window.RADAR;
  if (!R) return;

  // rows: [rank, slug, name, category, chains, tvl, change_7d, age_days, implied, watch, bucket, capital, hold, bridge]
  var ROWS = R.rows.map(function (a) {
    return { rank: a[0], slug: a[1], name: a[2], cat: a[3], chains: a[4], tvl: a[5], ch7: a[6], age: a[7], value: a[8], watch: a[9], bucket: a[10], capital: a[11], hold: a[12], bridge: a[13] };
  });
  // categories: [name, peers, multiple, median, low, high]
  var CATS = {};
  R.categories.forEach(function (c) { CATS[c[0]] = { name: c[0], peers: c[1], multiple: c[2], median: c[3], low: c[4], high: c[5] }; });
  // live: [slug, name, category, tvl, mcap, multiple, change_7d]
  var LIVE = R.live.map(function (a) { return { slug: a[0], name: a[1], cat: a[2], tvl: a[3], mcap: a[4], mult: a[5], ch7: a[6] }; });

  var $ = function (id) { return document.getElementById(id); };
  var esc = function (s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); };

  function money(n) {
    if (n === null || n === undefined) return '—';
    if (n >= 1e12) return '$' + (n / 1e12).toFixed(2) + 'T';
    if (n >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (n >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (n >= 1e3) return '$' + Math.round(n / 1e3) + 'K';
    return '$' + Math.round(n);
  }

  function pct(v) {
    if (v === null || v === undefined) return '<span class="mute">—</span>';
    var cls = v > 0 ? 'gain' : v < 0 ? 'loss' : 'mute';
    return '<span class="' + cls + '">' + (v > 0 ? '+' : '') + v.toFixed(1) + '%</span>';
  }

  function mult(row) {
    var c = CATS[row.cat];
    return c ? c.multiple : R.global_median;
  }

  // The band: the category's 25th and 75th percentile ratios, at the row's own growth and maturity.
  function band(row) {
    var c = CATS[row.cat];
    var m = mult(row);
    var shape = m > 0 ? row.value / (row.tvl * m) : 1;
    var lo = row.tvl * (c ? c.low : R.global_median * 0.6) * shape;
    var hi = row.tvl * (c ? c.high : R.global_median * 1.6) * shape;
    if (lo > hi) { var t = lo; lo = hi; hi = t; }
    return { lo: lo, hi: hi };
  }

  function fill(t, v) { return t.replace(/\{(\w+)\}/g, function (m, k) { return v[k] !== undefined ? v[k] : ''; }); }

  function plan(row) {
    var v = {
      name: row.name,
      chain: (row.chains || '').split('|')[0] || 'its main chain',
      capital: '$' + row.capital,
      hold: String(row.hold),
      gas: '$' + (row.capital >= 150 ? 8 : 4),
      gas2: '$2',
      gas3: '$1 to $6'
    };
    var steps = [R.plans.base[0]];
    if (row.bridge) steps.push(R.plans.bridge);
    steps.push(R.plans.actions[row.bucket] || R.plans.actions.generic);
    steps = steps.concat(R.plans.base.slice(1));
    return steps.map(function (s) { return { text: fill(s[0], v), cost: fill(s[1], v), time: fill(s[2], v) }; });
  }

  // ---------- header ----------
  $('f-date').textContent = R.as_of;
  $('f-board').textContent = R.board_size;
  $('f-watch').textContent = R.watchlist_size;
  $('f-live').textContent = R.live_size;
  $('f-model').textContent = R.model_version;
  $('s-hint').textContent = 'Each category’s multiple is the median market-cap over TVL of its live tokens; the whole market’s median is ' + R.global_median.toFixed(3) + '.';

  // ---------- filters ----------
  var byCat = {}, byChain = {};
  ROWS.forEach(function (r) {
    byCat[r.cat || 'Uncategorised'] = (byCat[r.cat || 'Uncategorised'] || 0) + 1;
    (r.chains || '').split('|').forEach(function (c) { if (c) byChain[c] = (byChain[c] || 0) + 1; });
  });
  Object.keys(byCat).sort(function (a, b) { return byCat[b] - byCat[a]; }).forEach(function (c) {
    var o = document.createElement('option'); o.value = c; o.textContent = c + ' (' + byCat[c] + ')'; $('cat').appendChild(o);
  });
  Object.keys(byChain).sort(function (a, b) { return byChain[b] - byChain[a]; }).forEach(function (c) {
    var o = document.createElement('option'); o.value = c; o.textContent = c + ' (' + byChain[c] + ')'; $('chain').appendChild(o);
  });

  var state = { q: '', cat: '', chain: '', sort: 'rank', watch: false };

  function visible() {
    var q = state.q.toLowerCase();
    var out = ROWS.filter(function (r) {
      if (state.watch && !r.watch) return false;
      if (state.cat && (r.cat || 'Uncategorised') !== state.cat) return false;
      if (state.chain && (r.chains || '').split('|').indexOf(state.chain) < 0) return false;
      if (q && (r.name + ' ' + r.cat + ' ' + r.chains + ' ' + r.slug).toLowerCase().indexOf(q) < 0) return false;
      return true;
    });
    var cmp = {
      rank: function (a, b) { return a.rank - b.rank; },
      value: function (a, b) { return b.value - a.value; },
      tvl: function (a, b) { return b.tvl - a.tvl; },
      growth: function (a, b) { return (b.ch7 === null ? -999 : b.ch7) - (a.ch7 === null ? -999 : a.ch7); },
      name: function (a, b) { return a.name.localeCompare(b.name); }
    }[state.sort];
    return out.sort(cmp);
  }

  function render() {
    var rows = visible();
    var html = rows.map(function (r) {
      var b = band(r);
      var m = mult(r);
      var c = CATS[r.cat];
      var span = b.hi > 0 ? Math.max(0, Math.min(100, ((r.value - b.lo) / (b.hi - b.lo)) * 100)) : 50;
      return '<tr class="' + (r.watch ? 'watch' : '') + '" data-slug="' + esc(r.slug) + '" tabindex="0">' +
        '<td class="rank">' + r.rank + '</td>' +
        '<td class="name">' + esc(r.name) + (r.watch ? '<span class="badge">watchlist</span>' : '') + '<small>' + esc(r.slug) + '</small></td>' +
        '<td class="cat">' + esc(r.cat || '—') + '</td>' +
        '<td class="chains">' + esc((r.chains || '').split('|').slice(0, 2).join(' · ')) + '</td>' +
        '<td class="num">' + money(r.tvl) + '</td>' +
        '<td class="num">' + pct(r.ch7) + '</td>' +
        '<td class="num value">' + money(r.value) + '</td>' +
        '<td class="c-band"><div class="band"><i style="left:' + span.toFixed(1) + '%"></i></div><span>' + money(b.lo) + ' – ' + money(b.hi) + '</span></td>' +
        '<td class="num c-peers">' + (c ? c.peers : '·') + '</td>' +
        '</tr>';
    }).join('');
    $('rows').innerHTML = html;
    $('count').textContent = rows.length + ' of ' + ROWS.length + ' protocols · ' + money(rows.reduce(function (s, r) { return s + r.value; }, 0)) + ' implied in view';
  }

  // ---------- detail ----------
  function openDetail(slug) {
    var r = ROWS.filter(function (x) { return x.slug === slug; })[0];
    if (!r) return;
    var c = CATS[r.cat];
    var m = mult(r);
    var b = band(r);
    var growth = r.ch7 === null ? 1 : 1 + (Math.max(-50, Math.min(100, r.ch7)) / 100) * R.model.growth_weight;
    var ageDays = r.age === null ? R.model.maturity_days / 2 : r.age;
    var maturity = R.model.maturity_floor + (Math.max(0, Math.min(R.model.maturity_days, ageDays)) / R.model.maturity_days) * R.model.maturity_range;
    var peers = LIVE.filter(function (l) { return l.cat === r.cat; }).sort(function (a, b2) { return b2.mult - a.mult; }).slice(0, 5);
    var steps = plan(r);

    var peerHtml = peers.length ? '<table class="peers"><tbody>' + peers.map(function (p) {
      return '<tr><td>' + esc(p.name) + '</td><td class="num">' + money(p.mcap) + '</td><td class="num">' + p.mult.toFixed(2) + '×</td></tr>';
    }).join('') + '</tbody></table>' : '<p class="mute">No live token in this category: the row borrows the market’s median.</p>';

    $('detail-body').innerHTML =
      '<div class="d-head"><h3>' + esc(r.name) + '</h3><div class="cat">' + esc(r.cat || 'Uncategorised') + ' · ' + esc((r.chains || '').split('|').slice(0, 3).join(', ')) + (r.watch ? ' · <span class="badge">watchlist</span>' : '') + '</div></div>' +
      '<div class="d-value">' + money(r.value) + '</div>' +
      '<div class="d-band">band ' + money(b.lo) + ' – ' + money(b.hi) + ' · rank ' + r.rank + ' of ' + R.board_size + '</div>' +
      '<div class="d-math">' +
        '<div><span>TVL, the snapshot’s own figure</span><span>' + money(r.tvl) + '</span></div>' +
        '<div><span>Category multiple' + (c ? ' · ' + c.peers + (c.peers === 1 ? ' live peer' : ' live peers') : ' · market median') + '</span><span>' + m.toFixed(3) + '×</span></div>' +
        '<div><span>Growth · 7d ' + (r.ch7 === null ? 'unreported' : (r.ch7 > 0 ? '+' : '') + r.ch7.toFixed(1) + '%') + ' at weight ' + R.model.growth_weight + '</span><span>' + growth.toFixed(3) + '×</span></div>' +
        '<div><span>Maturity · ' + (r.age === null ? 'age unreported' : r.age + ' days tracked') + '</span><span>' + maturity.toFixed(3) + '×</span></div>' +
        '<div><span>Implied value, computed from the unrounded factors above</span><span>' + money(r.value) + '</span></div>' +
      '</div>' +
      '<div class="d-section"><h4>How to farm it</h4><ol class="steps">' + steps.map(function (s) {
        return '<li>' + esc(s.text) + '<span class="meta">Cost: <b>' + esc(s.cost) + '</b> · Time: <b>' + esc(s.time) + '</b></span></li>';
      }).join('') + '</ol></div>' +
      '<div class="d-section"><h4>Live peers in ' + esc(r.cat || 'this category') + '</h4>' + peerHtml + '</div>';

    $('detail').hidden = false;
  }

  $('rows').addEventListener('click', function (e) {
    var tr = e.target.closest('tr[data-slug]');
    if (tr) openDetail(tr.getAttribute('data-slug'));
  });
  $('rows').addEventListener('keydown', function (e) {
    if (e.key !== 'Enter') return;
    var tr = e.target.closest('tr[data-slug]');
    if (tr) openDetail(tr.getAttribute('data-slug'));
  });
  $('close').addEventListener('click', function () { $('detail').hidden = true; });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') $('detail').hidden = true; });

  // ---------- live tokens ----------
  $('live-rows').innerHTML = LIVE.map(function (l) {
    return '<tr><td class="name">' + esc(l.name) + '</td><td class="cat">' + esc(l.cat || '—') + '</td>' +
      '<td class="num">' + money(l.tvl) + '</td><td class="num">' + money(l.mcap) + '</td>' +
      '<td class="num value">' + l.mult.toFixed(2) + '×</td><td class="num">' + pct(l.ch7) + '</td></tr>';
  }).join('');

  // ---------- method: the category table ----------
  $('cat-rows').innerHTML = R.categories.map(function (c) {
    return '<tr><td class="name">' + esc(c[0]) + '</td><td class="num">' + c[1] + '</td><td class="num">' + c[3].toFixed(3) + '</td>' +
      '<td class="num">' + c[4].toFixed(3) + '</td><td class="num">' + c[5].toFixed(3) + '</td><td class="num value">' + c[2].toFixed(3) + '×</td></tr>';
  }).join('');

  // ---------- tabs ----------
  Array.prototype.forEach.call(document.querySelectorAll('.tab'), function (tab) {
    tab.addEventListener('click', function () {
      Array.prototype.forEach.call(document.querySelectorAll('.tab'), function (t) { t.classList.toggle('on', t === tab); });
      ['board', 'live', 'method'].forEach(function (v) { $('view-' + v).hidden = v !== tab.getAttribute('data-view'); });
    });
  });

  // ---------- controls ----------
  $('q').addEventListener('input', function (e) { state.q = e.target.value; render(); });
  $('cat').addEventListener('change', function (e) { state.cat = e.target.value; render(); });
  $('chain').addEventListener('change', function (e) { state.chain = e.target.value; render(); });
  $('sort').addEventListener('change', function (e) { state.sort = e.target.value; render(); });
  $('watch').addEventListener('change', function (e) { state.watch = e.target.checked; render(); });

  render();
})();
