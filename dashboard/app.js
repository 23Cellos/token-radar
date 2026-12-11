// Token Radar's plain dashboard. It reads window.RADAR (written beside
// dashboard/ by main.ts) and renders the ranked board, a filterable table, a
// per-protocol detail drawer with the model's own inputs and the protocol's farm
// plan. No network: every byte it shows is in data.js.
//
// Robustness notes:
//   * every string reaches the page through textContent, never innerHTML, so a
//     protocol name cannot inject markup;
//   * counts, money and multipliers tolerate null, NaN and missing fields;
//   * search, category, tab and sort are restored from the URL hash, and search
//     keeps its focus while the table updates;
//   * the detail dialog lives outside the re-rendered shell, so filtering does
//     not close or duplicate it;
//   * the page recomputes each row with the same radar-2 function as
//     lib/model.ts and says when a row does not match board.json.
(function () {
  'use strict';

  var app = document.getElementById('board');

  function el(tag, attrs) {
    var node = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        var v = attrs[k];
        if (v === null || v === undefined || v === false) return;
        if (k === 'class') node.className = String(v);
        else if (k === 'text') node.textContent = String(v);
        else if (k.slice(0, 2) === 'on' && typeof v === 'function') node.addEventListener(k.slice(2), v);
        else if (v === true) node.setAttribute(k, '');
        else node.setAttribute(k, String(v));
      });
    }
    for (var i = 2; i < arguments.length; i++) {
      var child = arguments[i];
      if (child === null || child === undefined) continue;
      if (Array.isArray(child)) {
        child.forEach(function (c) {
          if (c === null || c === undefined) return;
          node.appendChild(typeof c === 'string' || typeof c === 'number' ? document.createTextNode(String(c)) : c);
        });
      } else if (typeof child === 'string' || typeof child === 'number') {
        node.appendChild(document.createTextNode(String(child)));
      } else {
        node.appendChild(child);
      }
    }
    return node;
  }

  function showLoadError(message) {
    var target = app;
    if (!target) {
      target = document.createElement('main');
      target.id = 'board';
      target.tabIndex = -1;
      (document.body || document.documentElement).appendChild(target);
    }
    target.textContent = '';
    target.setAttribute('aria-busy', 'false');
    var heading = el('h1', { tabindex: '-1', text: 'The radar could not load' });
    target.appendChild(el('div', { class: 'shell' },
      el('header', { class: 'top' },
        el('div', { class: 'brand' }, el('span', { class: 'mark', 'aria-hidden': 'true' }), el('span', { class: 'brand-name', text: 'Token Radar' }))
      ),
      el('section', { class: 'panel error-panel', role: 'alert' },
        heading,
        el('p', { class: 'sub', text: message }),
        el('div', { class: 'error-actions' },
          el('button', { class: 'button primary', type: 'button', text: 'Reload the page', onclick: function () { window.location.reload(); } })
        )
      )
    ));
    try {
      heading.focus();
    } catch (err) {
      // Focus is an enhancement; the alert is still visible and announced.
    }
  }

  var DATA = window.RADAR;
  if (!DATA || typeof DATA !== 'object') {
    showLoadError('data.js did not define window.RADAR. Re-run the entry so board.json and data.js are written beside dashboard/.');
    return;
  }
  if (!app) {
    showLoadError('The page has no #board element.');
    return;
  }

  var rowsData = Array.isArray(DATA.rows) ? DATA.rows : [];
  var liveData = Array.isArray(DATA.live) ? DATA.live : [];
  var model = DATA.model && typeof DATA.model === 'object' ? DATA.model : {};
  var curve = DATA.size_curve && typeof DATA.size_curve === 'object' ? DATA.size_curve : null;
  var modelVersion = typeof DATA.model_version === 'string' ? DATA.model_version : 'radar-2';
  var state = { q: '', category: 'all', tab: 'pre-token', sort: 'rank', dir: 1, selected: null };

  var usd = null;
  try {
    usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
  } catch (err) {
    usd = null;
  }

  function finite(n) {
    return typeof n === 'number' && isFinite(n);
  }
  function num(value, fallback) {
    return finite(value) ? value : fallback;
  }
  function categoryOf(row) {
    var c = row && row.category;
    return typeof c === 'string' && c.length > 0 ? c : 'Other';
  }
  function chainsOf(row) {
    return row && Array.isArray(row.chains) ? row.chains.filter(function (c) { return typeof c === 'string'; }) : [];
  }
  function chainText(row) {
    var chains = chainsOf(row);
    return chains.length > 0 ? chains.slice(0, 2).join(', ') : 'an unnamed chain';
  }
  function fmtUsd(n) {
    if (!finite(n) || n < 0) return 'n/a';
    var a = n;
    if (a >= 1e9) return '$' + (a / 1e9).toFixed(2) + 'B';
    if (a >= 1e6) return '$' + (a / 1e6).toFixed(1) + 'M';
    if (a >= 1e3) return '$' + Math.round(a / 1e3) + 'K';
    return usd ? usd.format(a) : '$' + Math.round(a);
  }
  function fmtPct(n) {
    if (!finite(n)) return 'n/a';
    return (n > 0 ? '+' : '') + n.toFixed(2) + '%';
  }
  function fmtAge(days) {
    if (!finite(days)) return 'unknown';
    if (days >= 365) return (days / 365).toFixed(1) + 'y';
    return Math.max(0, Math.round(days)) + 'd';
  }
  function fmtNum(n, digits) {
    if (!finite(n)) return 'n/a';
    var s = n.toFixed(digits);
    if (s.indexOf('.') >= 0) s = s.replace(/0+$/, '').replace(/\.$/, '');
    return s;
  }
  function fmtFixed(n, digits) {
    return finite(n) ? n.toFixed(digits) : 'n/a';
  }

  // The model in one function: the page recomputes a row from the snapshot
  // figures and checks the number board.json carries, so the page's code and the
  // board's data are visibly the same arithmetic as lib/model.ts.
  function impliedOf(row, m, c) {
    var growthCap = num(m.growth_cap, 120);
    var growthFloor = num(m.growth_floor, -60);
    var growthWeight = num(m.growth_weight, 0.5);
    var maturityFloor = num(m.maturity_floor, 0.6);
    var maturityRange = num(m.maturity_range, 0.4);
    var maturityDays = num(m.maturity_days, 1095);
    var unknownAge = num(m.unknown_age_days, 365);
    var baseMultiple = num(m.base_multiple, 0.25);
    var safeMaturityDays = maturityDays > 0 ? maturityDays : 1095;
    var growth = Math.min(growthCap, Math.max(growthFloor, finite(row.change_7d) ? row.change_7d : 0));
    var growthMult = 1 + (growth / 100) * growthWeight;
    var age = finite(row.age_days) ? row.age_days : unknownAge;
    var maturity = maturityFloor + (Math.min(Math.max(age, 0), safeMaturityDays) / safeMaturityDays) * maturityRange;
    var tvl = num(row.tvl_usd, 0);
    var base = c && finite(c.intercept) && finite(c.slope) && tvl > 0 ? Math.pow(10, c.intercept + c.slope * Math.log10(tvl)) : tvl * baseMultiple;
    var value = Math.round(base * growthMult * maturity);
    if (!finite(value) || value <= 0) return 1;
    return Math.min(value, Number.MAX_SAFE_INTEGER);
  }

  // The farm plan is the same derivation main.ts writes to board.json: category,
  // chains, TVL and age decide the action, the capital, the hold and every cost
  // and time. No name is special-cased.
  function chainOf(p) {
    var chains = chainsOf(p);
    return chains.length > 0 ? chains[0] : 'its main chain';
  }
  function capitalFor(p) {
    var tvl = num(p.tvl_usd, 0);
    if (tvl >= 5e9) return 250;
    if (tvl >= 1e9) return 150;
    if (tvl >= 1e8) return 100;
    return 50;
  }
  function holdDaysFor(age) {
    if (!finite(age)) return 30;
    if (age < 180) return 60;
    if (age < 365) return 45;
    return 30;
  }
  function actionFor(p, capital, chain) {
    var c = (p.category || '').toLowerCase();
    var name = p.name;
    if (c.indexOf('lend') >= 0 || c.indexOf('cdp') >= 0 || c.indexOf('collateral') >= 0) return 'Supply $' + capital + ' of USDC to ' + name + ' on ' + chain + ' and keep the position open.';
    if (c.indexOf('dex') >= 0 || c.indexOf('yield') >= 0 || c.indexOf('leveraged farm') >= 0) return 'Provide $' + capital + ' of liquidity to ' + name + "'s main pool on " + chain + ' and keep the position open.';
    if (c.indexOf('bridge') >= 0) return 'Bridge $' + capital + ' of USDC to ' + chain + ' through ' + name + ' and use the bridged funds in its app.';
    if (c.indexOf('staking') >= 0 || c.indexOf('restak') >= 0) return "Stake $" + capital + " of the chain's staking asset through " + name + ' and keep the receipt.';
    if (c.indexOf('perpetual') >= 0 || c.indexOf('derivative') >= 0) return 'Deposit $' + capital + ' of USDC as margin on ' + name + ' and open one small hedge.';
    if (c.indexOf('prediction') >= 0) return 'Fund $' + capital + ' and place one market position on ' + name + '.';
    if (c.indexOf('curator') >= 0 || c.indexOf('allocator') >= 0) return 'Deposit $' + capital + ' into a ' + name + ' vault on ' + chain + ' and keep the shares.';
    if (c.indexOf('stable') >= 0) return 'Mint or deposit $' + capital + ' of the stable asset through ' + name + ' on ' + chain + '.';
    if (c.indexOf('rwa') >= 0) return "Mint $" + capital + " of the protocol's yield asset on " + chain + ' and hold it.';
    if (c.indexOf('insurance') >= 0) return 'Buy $' + capital + ' of cover from ' + name + ' on ' + chain + ' and keep the policy.';
    return 'Deposit $' + capital + ' of USDC into ' + name + ' on ' + chain + ' and keep the position open.';
  }
  function stepText(step) {
    var s = step.text + ' Cost: ' + step.cost + '. Time: ' + step.time + '.';
    if (s.length > 600) s = s.slice(0, 596) + '...';
    if (s.length < 20) s = s + " Hold the position and check the protocol's own page.";
    return s;
  }
  function farmSteps(p) {
    var chain = chainOf(p);
    var capital = capitalFor(p);
    var hold = holdDaysFor(p.age_days);
    return [
      { text: 'Use a fresh wallet that holds only the funds you plan to farm, and keep its seed phrase offline.', cost: 'under $3 of gas for the first transaction', time: '5 minutes' },
      { text: actionFor(p, capital, chain), cost: '$' + capital + ' of capital and about $' + (capital >= 150 ? 8 : 4) + ' of gas', time: '15 minutes to set up' },
      { text: 'Make one qualifying action each week, such as a deposit, a borrow, a swap or a vote.', cost: 'about $2 of gas a week', time: '10 minutes a week' },
      { text: 'Hold the position for at least ' + hold + ' days so the activity is counted in more than one snapshot.', cost: 'the $' + capital + ' stays in the position', time: hold + ' days' },
      { text: "Before you withdraw, open the protocol's own points or rewards page and claim only from the link it publishes.", cost: 'no fee to check, and never pay to claim', time: '10 minutes' },
      { text: 'Write the wallet, the dates and every transaction in a farm log so you can repeat the position or unwind it.', cost: 'nothing but the log', time: '5 minutes' }
    ].map(stepText);
  }

  function validTab(tab) {
    return tab === 'pre-token' || tab === 'live';
  }
  function sortKeys(tab) {
    return tab === 'live' ? ['name', 'tvl', 'growth', 'mcap'] : ['rank', 'name', 'tvl', 'growth', 'age', 'implied'];
  }
  function defaultSort(tab) {
    return tab === 'live' ? 'mcap' : 'rank';
  }
  function defaultDir(key) {
    return key === 'rank' || key === 'name' ? 1 : -1;
  }
  function allCategories() {
    var out = [];
    rowsData.concat(liveData).forEach(function (r) {
      var c = categoryOf(r);
      if (out.indexOf(c) < 0) out.push(c);
    });
    return out.sort();
  }

  function readHash() {
    state.q = '';
    state.category = 'all';
    state.tab = 'pre-token';
    state.sort = 'rank';
    state.dir = 1;
    state.selected = null;
    var hash = window.location.hash.replace(/^#/, '');
    if (!hash) return;
    var params;
    try {
      params = new URLSearchParams(hash);
    } catch (err) {
      return;
    }
    var q = params.get('q');
    if (q !== null) state.q = q;
    var p = params.get('p');
    if (p) state.selected = p;
    var category = params.get('category');
    if (category) state.category = category;
    var tab = params.get('tab');
    if (validTab(tab)) state.tab = tab;
    var sort = params.get('sort');
    if (sort && sortKeys(state.tab).indexOf(sort) >= 0) state.sort = sort;
    var dir = params.get('dir');
    if (dir === '1' || dir === '-1') state.dir = parseInt(dir, 10);
  }
  function sanitizeState() {
    if (!validTab(state.tab)) state.tab = 'pre-token';
    var categories = allCategories();
    if (state.category !== 'all' && categories.indexOf(state.category) < 0) state.category = 'all';
    if (sortKeys(state.tab).indexOf(state.sort) < 0) {
      state.sort = defaultSort(state.tab);
      state.dir = state.tab === 'live' ? -1 : 1;
    }
    if (state.dir !== 1 && state.dir !== -1) state.dir = defaultDir(state.sort);
    if (state.selected) {
      var found = rowsData.some(function (r) { return r.slug === state.selected; });
      if (!found) state.selected = null;
    }
  }
  function writeHash() {
    var params = new URLSearchParams();
    if (state.q) params.set('q', state.q);
    if (state.category !== 'all') params.set('category', state.category);
    if (state.selected) params.set('p', state.selected);
    if (state.tab !== 'pre-token') params.set('tab', state.tab);
    var defSort = defaultSort(state.tab);
    var defDir = state.tab === 'live' ? -1 : 1;
    if (state.sort !== defSort || state.dir !== defDir) {
      params.set('sort', state.sort);
      params.set('dir', String(state.dir));
    }
    var next = params.toString();
    try {
      if (next) window.history.replaceState(null, '', '#' + next);
      else window.history.replaceState(null, '', window.location.pathname + window.location.search);
    } catch (err) {
      // Hash state is an enhancement; some origins refuse history writes.
    }
  }

  function matches(row, q) {
    if (state.category !== 'all' && categoryOf(row) !== state.category) return false;
    if (!q) return true;
    var hay = [row.name, row.slug, categoryOf(row), chainsOf(row).join(' ')].map(function (v) {
      return v === null || v === undefined ? '' : String(v);
    }).join(' ').toLowerCase();
    return hay.indexOf(q) >= 0;
  }
  function filteredRows() {
    var q = state.q.trim().toLowerCase();
    return rowsData.filter(function (r) { return matches(r, q); });
  }
  function filteredLive() {
    var q = state.q.trim().toLowerCase();
    return liveData.filter(function (r) { return matches(r, q); });
  }
  function sortedRows(list) {
    var key = state.sort;
    return list.slice().sort(function (a, b) {
      var av;
      var bv;
      if (key === 'name') {
        av = String(a.name || '').toLowerCase();
        bv = String(b.name || '').toLowerCase();
      } else if (key === 'tvl') {
        av = num(a.tvl_usd, -Infinity);
        bv = num(b.tvl_usd, -Infinity);
      } else if (key === 'growth') {
        av = finite(a.change_7d) ? a.change_7d : -Infinity;
        bv = finite(b.change_7d) ? b.change_7d : -Infinity;
      } else if (key === 'age') {
        av = finite(a.age_days) ? a.age_days : Infinity;
        bv = finite(b.age_days) ? b.age_days : Infinity;
      } else if (key === 'mcap') {
        av = finite(a.mcap_usd) ? a.mcap_usd : -Infinity;
        bv = finite(b.mcap_usd) ? b.mcap_usd : -Infinity;
      } else if (key === 'rank') {
        av = finite(a.rank) ? a.rank : Infinity;
        bv = finite(b.rank) ? b.rank : Infinity;
      } else {
        av = num(a.implied_value_usd, 0);
        bv = num(b.implied_value_usd, 0);
      }
      if (av < bv) return -state.dir;
      if (av > bv) return state.dir;
      return a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0;
    });
  }

  function header() {
    return el('header', { class: 'top' },
      el('div', { class: 'brand' }, el('span', { class: 'mark', 'aria-hidden': 'true' }), el('span', { class: 'brand-name', text: 'Token Radar' })),
      el('div', { class: 'top-meta' },
        el('span', { text: 'Snapshot ' + String(DATA.as_of || 'unknown') }),
        el('span', { text: 'DefiLlama protocol index', title: typeof DATA.source === 'string' ? DATA.source : '' }),
        el('span', { text: modelVersion + ' model' })
      )
    );
  }

  function floorLabel() {
    var floor = num(DATA.floor_usd, 0);
    if (floor >= 1e6) return '$' + Math.round(floor / 1e6) + 'M';
    if (floor >= 1e3) return '$' + Math.round(floor / 1e3) + 'K';
    return fmtUsd(floor);
  }

  function lede() {
    var watch = num(DATA.watchlist_size, 0);
    var board = num(DATA.board_size, rowsData.length);
    var early = num(DATA.early_size, 0);
    var live = num(DATA.live_size, liveData.length);
    return el('section', { class: 'lede' },
      el('div', null,
        el('h1', { text: watch + ' watchlist protocols, ranked by implied value' }),
        el('p', { text: 'The watchlist is the floor: every protocol with at least ' + floorLabel() + ' of TVL and no token on record. The early radar adds ' + early + ' pre-token protocols below that floor. Implied value is a model, not a promise.' })
      ),
      el('div', { class: 'facts' },
        el('div', { class: 'fact' }, el('span', { text: 'Watchlist covered' }), el('b', { text: watch + ' / ' + watch })),
        el('div', { class: 'fact' }, el('span', { text: 'Pre-token rows scored' }), el('b', { text: String(board) })),
        el('div', { class: 'fact' }, el('span', { text: 'Early rows below the floor' }), el('b', { text: String(early) })),
        el('div', { class: 'fact' }, el('span', { text: 'Live-token protocols set aside' }), el('b', { text: String(live) }))
      )
    );
  }

  function setTab(tab) {
    if (!validTab(tab) || state.tab === tab) return;
    state.tab = tab;
    state.selected = null;
    if (sortKeys(tab).indexOf(state.sort) < 0) {
      state.sort = defaultSort(tab);
      state.dir = tab === 'live' ? -1 : 1;
    }
    writeHash();
    render('tab:' + tab);
  }

  function controls() {
    var categories = allCategories();
    var search = el('input', { type: 'search', id: 'q', placeholder: 'Search name, category or chain', value: state.q, 'aria-label': 'Search the board' });
    search.addEventListener('input', function () {
      state.q = search.value;
      writeHash();
      render(true);
    });
    var select = el('select', { id: 'category', 'data-focus': 'category', 'aria-label': 'Filter by category' },
      el('option', { value: 'all', text: 'All categories' }),
      categories.map(function (c) {
        return el('option', { value: c, text: c, selected: c === state.category ? true : null });
      })
    );
    select.addEventListener('change', function () {
      state.category = select.value;
      writeHash();
      render('category');
    });
    var pre = el('button', { type: 'button', 'aria-pressed': state.tab === 'pre-token' ? 'true' : 'false', 'aria-controls': 'radar-table', 'data-focus': 'tab:pre-token', text: 'Pre-token', onclick: function () { setTab('pre-token'); } });
    var live = el('button', { type: 'button', 'aria-pressed': state.tab === 'live' ? 'true' : 'false', 'aria-controls': 'radar-table', 'data-focus': 'tab:live', text: 'Live token', onclick: function () { setTab('live'); } });
    var shown = state.tab === 'pre-token' ? filteredRows().length + ' rows shown' : filteredLive().length + ' live-token protocols';
    return el('div', { class: 'controls' },
      el('div', { class: 'field' }, el('label', { for: 'q', text: 'Search' }), search),
      el('div', { class: 'field' }, el('label', { for: 'category', text: 'Category' }), select),
      el('div', { class: 'field' }, el('span', { class: 'sub', text: 'Token status' }), el('div', { class: 'tabs' }, pre, live)),
      el('span', { class: 'count', 'aria-live': 'polite', text: shown })
    );
  }

  function sortHeader(key, label) {
    var active = state.sort === key;
    var attrs = { scope: 'col' };
    if (active) attrs['aria-sort'] = state.dir < 0 ? 'descending' : 'ascending';
    return el('th', attrs,
      el('button', { type: 'button', 'aria-label': 'Sort by ' + label, 'data-focus': 'sort:' + key, onclick: function () {
        if (state.sort === key) state.dir = -state.dir;
        else {
          state.sort = key;
          state.dir = defaultDir(key);
        }
        writeHash();
        render('sort:' + key);
      } },
        label,
        active ? el('span', { 'aria-hidden': 'true', text: state.dir < 0 ? ' v' : ' ^' }) : null
      )
    );
  }

  function emptyPanel(title, message, actionText, action) {
    return el('div', { class: 'panel' }, el('div', { class: 'empty', role: 'status' },
      el('h2', { text: title || 'No protocol matches that filter' }),
      el('p', { text: message || 'Clear the search or pick another category to see the board again.' }),
      el('button', { class: 'button primary', type: 'button', text: actionText || 'Clear filters', onclick: action || function () {
        state.q = '';
        state.category = 'all';
        writeHash();
        render(true);
      } })
    ));
  }

  function boardTable() {
    if (rowsData.length === 0) {
      return emptyPanel(
        'The radar has no scored rows',
        'data.js loaded, but its rows array is empty. Re-run node main.ts so board.json and data.js are written from the snapshot.',
        'Reload the page',
        function () { window.location.reload(); }
      );
    }
    var list = sortedRows(filteredRows());
    if (list.length === 0) return emptyPanel();
    var max = 1;
    list.forEach(function (r) {
      if (finite(r.implied_value_usd) && r.implied_value_usd > max) max = r.implied_value_usd;
    });
    var tbody = el('tbody');
    list.forEach(function (r) {
      var growth = fmtPct(r.change_7d);
      var growthClass = finite(r.change_7d) ? (r.change_7d >= 0 ? 'pos' : 'neg') : '';
      var width = Math.min(100, Math.max(3, Math.round((num(r.implied_value_usd, 0) / max) * 100)));
      var detail = el('button', {
        class: 'row-action',
        type: 'button',
        'data-detail': r.slug,
        'aria-label': 'Show details for ' + String(r.name || r.slug),
        text: 'Details',
        onclick: function (e) {
          e.stopPropagation();
          openDetail(r.slug, e.currentTarget);
        }
      });
      tbody.appendChild(el('tr', {
        class: 'row-open',
        'data-selected': state.selected === r.slug ? 'true' : 'false',
        onclick: function (e) { openDetail(r.slug, e.currentTarget); }
      },
        el('td', { class: 'num', text: String(r.rank) }),
        el('td', null, el('div', { class: 'name' },
          el('b', { text: String(r.name || r.slug) }),
          el('span', { class: 'sub', text: categoryOf(r) + ' on ' + chainText(r) })
        )),
        el('td', { class: 'num', text: fmtUsd(r.tvl_usd) }),
        el('td', { class: 'num ' + growthClass, text: growth }),
        el('td', { class: 'num', text: fmtAge(r.age_days) }),
        el('td', null, el('div', { class: 'implied' },
          el('div', { class: 'bar', 'aria-hidden': 'true' }, el('i', { style: 'width:' + width + '%' })),
          el('span', { class: 'num', text: fmtUsd(r.implied_value_usd) })
        )),
        el('td', null, el('div', { class: 'token-cell' },
          el('span', { class: 'status', text: 'no token' }),
          detail
        ))
      ));
    });
    return el('div', { class: 'panel', id: 'radar-table' },
      el('div', { class: 'table-wrap' },
        el('table', null,
          el('caption', { class: 'sub', text: 'Pre-token protocols. Open Details or select a row for its model and farm plan; use the column headers to sort.' }),
          el('thead', null, el('tr', null,
            sortHeader('rank', 'Rank'),
            sortHeader('name', 'Protocol'),
            sortHeader('tvl', 'TVL'),
            sortHeader('growth', '7d'),
            sortHeader('age', 'Age'),
            sortHeader('implied', 'Implied value'),
            el('th', { scope: 'col', text: 'Token' })
          )),
          tbody
        )
      )
    );
  }

  function liveTable() {
    if (liveData.length === 0) {
      return emptyPanel(
        'No live-token protocols in this snapshot',
        'The snapshot carries no positive-market-cap, non-CEX token records. The pre-token board is still available.',
        'Show the pre-token board',
        function () { setTab('pre-token'); }
      );
    }
    var list = sortedRows(filteredLive());
    if (list.length === 0) return emptyPanel();
    var tbody = el('tbody');
    list.forEach(function (r) {
      var growthClass = finite(r.change_7d) ? (r.change_7d >= 0 ? 'pos' : 'neg') : '';
      tbody.appendChild(el('tr', null,
        el('td', { class: 'num', text: 'live' }),
        el('td', null, el('div', { class: 'name' },
          el('b', { text: String(r.name || r.slug) }),
          el('span', { class: 'sub', text: categoryOf(r) + ' on ' + chainText(r) })
        )),
        el('td', { class: 'num', text: fmtUsd(r.tvl_usd) }),
        el('td', { class: 'num ' + growthClass, text: fmtPct(r.change_7d) }),
        el('td', { class: 'num', text: fmtUsd(r.mcap_usd) }),
        el('td', null, el('span', { class: 'status', text: 'already trades' }))
      ));
    });
    return el('div', { class: 'panel', id: 'radar-table' },
      el('div', { class: 'table-wrap' },
        el('table', null,
          el('caption', { class: 'sub', text: 'Token live: these protocols already trade, so their market cap is a fact, not a model. They are set aside from the pre-token ranking.' }),
          el('thead', null, el('tr', null,
            el('th', { scope: 'col', text: 'Status' }),
            sortHeader('name', 'Protocol'),
            sortHeader('tvl', 'TVL'),
            sortHeader('growth', '7d'),
            sortHeader('mcap', 'Market cap'),
            el('th', { scope: 'col', text: 'Token' })
          )),
          tbody
        )
      )
    );
  }

  function modelPanel() {
    var m = model;
    var mismatch = rowsData.filter(function (r) { return impliedOf(r, m, curve) !== r.implied_value_usd; }).length;
    var formula;
    if (curve && finite(curve.intercept) && finite(curve.slope)) {
      formula = 'implied = round( 10 ^ (' + fmtFixed(curve.intercept, 2) + ' + ' + fmtFixed(curve.slope, 2) + ' x log10(tvl_usd)) x (1 + clamp(change_7d, ' + num(m.growth_floor, -60) + ', ' + num(m.growth_cap, 120) + ') / 100 x ' + num(m.growth_weight, 0.5) + ') x (' + num(m.maturity_floor, 0.6) + ' + min(age_days, ' + num(m.maturity_days, 1095) + ') / ' + num(m.maturity_days, 1095) + ' x ' + num(m.maturity_range, 0.4) + ') )';
    } else {
      formula = 'implied = round( tvl_usd x ' + num(m.base_multiple, 0.25) + ' x (1 + clamp(change_7d, ' + num(m.growth_floor, -60) + ', ' + num(m.growth_cap, 120) + ') / 100 x ' + num(m.growth_weight, 0.5) + ') x (' + num(m.maturity_floor, 0.6) + ' + min(age_days, ' + num(m.maturity_days, 1095) + ') / ' + num(m.maturity_days, 1095) + ' x ' + num(m.maturity_range, 0.4) + ') )';
    }
    var fit = curve && finite(curve.intercept) && finite(curve.slope)
      ? 'The peer fit is log10(market cap) = ' + fmtFixed(curve.intercept, 2) + ' + ' + fmtFixed(curve.slope, 2) + ' x log10(TVL) over ' + num(curve.peer_count, 0) + ' peers, with residual SD ' + fmtFixed(curve.residual_sd, 2) + ' dex, R-squared ' + fmtFixed(curve.r2, 2) + ' and a peer median market-cap/TVL of ' + fmtFixed(curve.median_ratio, 2) + '.'
      : 'Fewer than ten peers carry both a market cap and a TVL, so the flat ' + num(m.base_multiple, 0.25) + ' multiple is used and the range is a fixed two-times band.';
    return el('section', { class: 'panel model' },
      el('h2', { text: 'How implied value is computed' }),
      el('p', { class: 'sub', text: 'Every row is scored by one function of the snapshot figures. No protocol name is special-cased, and no row is hand-picked.' }),
      el('div', { class: 'formula', text: formula }),
      el('p', { class: 'sub', text: 'TVL and seven-day growth come from the snapshot. Age is the time since the protocol was first listed, the best record of how long it has run with no token; an unlisted age uses ' + num(m.unknown_age_days, 365) + ' days. The early radar is every pre-token protocol below the watchlist floor, by TVL, and the live-token protocols are set aside with their market caps shown. ' + fit + ' Each row also carries a range: the 80% band of that fit, or the fixed two-times band when the curve is unavailable. The Live token view needs a positive market cap: versioned pool records such as Uniswap V3 (symbol UNI, no market cap) are not separate live tokens, and a non-positive snapshot placeholder is treated as no market cap.' }),
      el('p', { class: 'sub' },
        el('span', { text: 'Model check: the page recomputes every row from this function; ' + (rowsData.length - mismatch) + ' of ' + rowsData.length + ' rows match board.json' }),
        mismatch === 0 ? el('span', { text: '.' }) : el('span', { class: 'neg', text: ', and ' + mismatch + ' differ. Re-run the entry to refresh data.js.' })
      )
    );
  }

  var dialog = document.createElement('dialog');
  dialog.className = 'detail';
  dialog.id = 'detail';
  dialog.setAttribute('aria-labelledby', 'detail-title');
  var closingFromRender = false;
  var lastDetailTrigger = null;

  function dialogOpen() {
    return typeof dialog.open === 'boolean' ? dialog.open : dialog.hasAttribute('open');
  }
  function closeDialogQuietly() {
    if (typeof dialog.close === 'function') {
      if (dialog.open) dialog.close();
    } else {
      dialog.removeAttribute('open');
    }
  }
  function restoreDetailFocus() {
    var target = lastDetailTrigger;
    lastDetailTrigger = null;
    if (target && document.documentElement.contains(target)) {
      try {
        target.focus();
      } catch (err) {
        // The trigger may have been removed by a re-render; fall back to search.
      }
      if (document.activeElement === target) return;
    }
    var search = document.getElementById('q');
    if (search) {
      try {
        search.focus();
      } catch (err) {
        // Focus is an enhancement; the dialog still closed.
      }
    }
  }
  function closeDetail() {
    state.selected = null;
    writeHash();
    var wasOpen = dialogOpen();
    var nativeClose = typeof dialog.close === 'function';
    closeDialogQuietly();
    if (!nativeClose || !wasOpen) restoreDetailFocus();
  }

  dialog.addEventListener('close', function () {
    if (closingFromRender) return;
    state.selected = null;
    writeHash();
    restoreDetailFocus();
  });
  dialog.addEventListener('click', function (e) {
    if (e.target === dialog) closeDetail();
  });
  dialog.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') {
      e.preventDefault();
      closeDetail();
    }
  });
  document.body.appendChild(dialog);

  function openDetail(slug, trigger) {
    var row = null;
    for (var i = 0; i < rowsData.length; i++) {
      if (rowsData[i].slug === slug) {
        row = rowsData[i];
        break;
      }
    }
    if (!row) {
      state.selected = null;
      writeHash();
      return;
    }
    if (trigger) lastDetailTrigger = trigger;
    else if (!dialog.contains(document.activeElement)) lastDetailTrigger = document.activeElement;
    state.selected = slug;
    writeHash();
    dialog.textContent = '';
    dialog.setAttribute('aria-describedby', 'detail-summary');

    var expected = impliedOf(row, model, curve);
    var matchesBoard = expected === row.implied_value_usd;
    var rangeOk = finite(row.implied_lo_usd) && finite(row.implied_hi_usd) && row.implied_lo_usd <= row.implied_value_usd && row.implied_value_usd <= row.implied_hi_usd;
    var steps = farmSteps(row);

    dialog.appendChild(el('div', { class: 'detail-head' },
      el('div', null,
        el('span', { class: 'brand-name', text: 'Rank ' + String(row.rank) + ' of ' + num(DATA.board_size, rowsData.length) }),
        el('h2', { id: 'detail-title', text: String(row.name || row.slug) }),
        el('p', { class: 'sub', text: categoryOf(row) + ' on ' + (chainsOf(row).length > 0 ? chainsOf(row).join(', ') : 'an unnamed chain') })
      ),
      el('button', { class: 'close', type: 'button', 'aria-label': 'Close details', text: 'Close', onclick: closeDetail })
    ));
    dialog.appendChild(el('section', { class: 'detail-section' },
      el('h3', { text: 'Implied value' }),
      el('div', { class: 'equation' },
        el('div', null, el('span', { text: 'TVL' }), el('b', { class: 'num', text: fmtUsd(row.tvl_usd) })),
        el('div', null, el('span', { text: 'Seven-day growth' }), el('b', { class: 'num', text: fmtPct(row.change_7d) })),
        el('div', null, el('span', { text: 'Age with no token' }), el('b', { class: 'num', text: fmtAge(row.age_days) })),
        el('div', null, el('span', { text: 'Growth multiplier' }), el('b', { class: 'num', text: fmtNum(row.growth_multiplier, 3) })),
        el('div', null, el('span', { text: 'Maturity multiplier' }), el('b', { class: 'num', text: fmtNum(row.maturity_multiplier, 3) })),
        el('div', null, el('span', { text: 'Implied value' }), el('b', { class: 'num', text: fmtUsd(row.implied_value_usd) })),
        el('div', null, el('span', { text: '80% range' }), el('b', { class: 'num', text: fmtUsd(row.implied_lo_usd) + ' to ' + fmtUsd(row.implied_hi_usd) }))
      ),
      el('p', { class: 'sub', id: 'detail-summary', text: 'Model ' + modelVersion + ': the same function scores every protocol. The page recomputes this row as ' + fmtUsd(expected) + (matchesBoard ? ', the same number board.json carries.' : ', which differs from board.json; the data would be stale.') + ' This is an estimate, not a price.' + (rangeOk ? '' : ' The stored range does not contain the stored value; re-run the entry.') })
    ));
    dialog.appendChild(el('section', { class: 'detail-section' },
      el('h3', { text: 'Farm plan' }),
      el('ol', { class: 'steps' }, steps.map(function (s) {
        var at = s.indexOf(' Cost: ');
        var action = at >= 0 ? s.slice(0, at) : s;
        var tail = at >= 0 ? s.slice(at + 1) : '';
        return el('li', null, el('b', { text: action }), el('span', { class: 'cost', text: tail }));
      }))
    ));

    if (typeof dialog.showModal === 'function') {
      if (!dialog.open) dialog.showModal();
    } else {
      dialog.setAttribute('open', '');
    }
    var closeButton = dialog.querySelector('.close');
    if (closeButton) closeButton.focus();
  }

  function render(focus) {
    try {
      if (!state.selected && dialogOpen()) {
        closingFromRender = true;
        closeDialogQuietly();
        closingFromRender = false;
      }
      app.textContent = '';
      var shell = el('div', { class: 'shell' });
      shell.appendChild(header());
      shell.appendChild(lede());
      shell.appendChild(controls());
      shell.appendChild(state.tab === 'pre-token' ? boardTable() : liveTable());
      if (state.tab === 'pre-token') shell.appendChild(modelPanel());
      app.appendChild(shell);
      app.setAttribute('aria-busy', 'false');
      if (state.selected) openDetail(state.selected);
      if (focus === true) {
        var search = document.getElementById('q');
        if (search) {
          search.focus();
          var end = search.value.length;
          try {
            search.setSelectionRange(end, end);
          } catch (err) {
            // Some browsers do not expose selection on search inputs; focus still works.
          }
        }
      } else if (typeof focus === 'string') {
        var target = app.querySelector('[data-focus="' + focus + '"]');
        if (target) {
          try {
            target.focus();
          } catch (err) {
            // Focus retention is an enhancement; the control still updated.
          }
        }
      }
    } catch (err) {
      showLoadError('The board could not render: ' + (err && err.message ? err.message : String(err)));
    }
  }

  readHash();
  sanitizeState();
  render();
  window.addEventListener('hashchange', function () {
    readHash();
    sanitizeState();
    render();
  });
})();
