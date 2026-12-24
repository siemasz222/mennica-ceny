'use strict';

const GRAMS_PER_OZ = 31.1034768;
const MAX_SERIES = 6;
const SLOT_VARS = ['--series-1', '--series-2', '--series-3', '--series-4', '--series-5', '--series-6'];
const DEFAULT_FEATURED = { zloto: 'zloto-31.1035', srebro: 'srebro-1000' }; // 1 oz złota, 1000 g srebra
const METAL_GEN = { zloto: 'złota', srebro: 'srebra' };

const params = new URLSearchParams(location.search);
const state = {
  demo: params.has('demo'),
  metal: 'zloto',
  range: 0,
  mode: 'pln',
  selected: { zloto: [], srebro: [] }, // [{id, slot}]
  featured: { ...DEFAULT_FEATURED },
  sort: { key: 'weight', asc: true },
};

let D = null; // dane po przetworzeniu
const charts = {};
// Telefon: zamiast dymka nad wykresem ceny z dotkniętego dnia pokazujemy w pasku nad wykresem,
// żeby dymek nie zasłaniał linii.
const NARROW = window.matchMedia('(max-width: 700px)');
const readouts = { line: null, premium: null }; // funkcja (indeks dnia) -> wypełnia pasek

// ------------------------------------------------------------ formatowanie

const NBSP = ' ';
function groupInt(n) {
  return String(Math.abs(Math.trunc(n))).replace(/\B(?=(\d{3})+(?!\d))/g, NBSP);
}
function fmtGrosze(g) {
  const sign = g < 0 ? '−' : '';
  const a = Math.abs(g);
  return `${sign}${groupInt(Math.floor(a / 100))},${String(a % 100).padStart(2, '0')}${NBSP}zł`;
}
function fmtNum(x, d = 2) {
  const sign = x < 0 ? '−' : '';
  const [i, f] = Math.abs(x).toFixed(d).split('.');
  return sign + groupInt(Number(i)) + (d ? ',' + f : '');
}
function fmtPct(x, d = 1, signed = true) {
  const v = Math.abs(x * 100).toFixed(d).replace('.', ',');
  if (!signed) return (x < 0 ? '−' : '') + v + '%';
  return (x > 0 ? '+' : x < 0 ? '−' : '±') + v + '%';
}
function fmtDate(iso) {
  const [y, m, d] = iso.split('-');
  return `${Number(d)}.${m}.${y}`;
}
function daysWord(n) {
  return n === 1 ? 'dzień' : 'dni';
}
function stockPill(inStock, short = false) {
  return inStock ? '<span class="pill on">na stanie</span>' : `<span class="pill off">${short ? 'brak' : 'brak na stanie'}</span>`;
}
function arrow(x) {
  return x > 0 ? '▲ ' : x < 0 ? '▼ ' : '';
}
function esc(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

// ------------------------------------------------------------ daty

function addDays(iso, n) {
  const [y, m, d] = iso.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return t.toISOString().slice(0, 10);
}
function calendar(from, to) {
  const out = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}

// ------------------------------------------------------------ wczytanie

async function loadText(url) {
  const r = await fetch(url, { cache: 'no-cache' });
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  return r.text();
}
function parseCsv(text) {
  const lines = text.trim().split(/\r?\n/);
  const head = lines.shift().split(',');
  return lines.filter(Boolean).map((line) => {
    const cells = line.split(',');
    const o = {};
    head.forEach((h, i) => { o[h] = cells[i] ?? ''; });
    return o;
  });
}

const HOUSE = 'Mennica Polska';
function isCast(bar) {
  return /odlewan/i.test(`${bar.name} ${bar.label} ${bar.url}`);
}
// Która z dwóch ofert tego samego dnia jest lepsza: najpierw dostępna, potem tańsza,
// a przy równej cenie Mennica Polska (żeby producent na wykresie nie skakał bez powodu).
function compareOffers(a, b) {
  return b.s - a.s || a.p - b.p || (b.bar.producer === HOUSE) - (a.bar.producer === HOUSE) || a.bar.sku.localeCompare(b.bar.sku);
}
// Jedna pozycja na gramaturę. Każdego dnia ma cenę najtańszej sztabki (dowolny producent,
// bez odlewanych); `offers` to wszystkie oferty z tego dnia, od najlepszej.
function cheapestByWeight(bars, priceRows) {
  const products = {};
  const series = {};
  for (const r of priceRows) {
    const bar = bars[r.product_id];
    if (!bar || isCast(bar) || r.price_check === 'hit') continue; // hity cenowe: pasek na górze (currentHits), nie cena standardowa
    const id = `${bar.metal}-${bar.weight_g}`;
    if (!products[id]) {
      const ounce = Math.abs(bar.weight_g - GRAMS_PER_OZ) < 0.01;
      const label = ounce ? '1 oz' : /[\d.,]+\s*(?:g|oz)\b/i.exec(bar.label)[0];
      products[id] = { id, metal: bar.metal, weight_g: bar.weight_g, label, display: label };
      series[id] = new Map();
    }
    const day = series[id].get(r.date) || { offers: [] };
    day.offers.push({
      p: Number(r.price_grosze),
      s: r.in_stock === '1',
      www: r.price_check === 'www', // cena z www.mennica.com.pl, bez hitów cenowych sklepu i innych producentów
      at: r.fetched_at_utc,
      bar,
    });
    series[id].set(r.date, day);
  }
  for (const m of Object.values(series)) {
    for (const day of m.values()) {
      day.offers.sort(compareOffers);
      Object.assign(day, day.offers[0]);
    }
  }
  return { products, series };
}

// Hity z ostatniego odczytu sklepu, od najtańszego za gram. Starszych niż dzień nie pokazujemy, bo mogły się skończyć.
function currentHits(bars, priceRows, lastDate) {
  const shopDate = priceRows.reduce((max, r) => (r.price_check !== 'www' && r.date > max ? r.date : max), '');
  if (!shopDate || shopDate < addDays(lastDate, -1)) return [];
  return priceRows
    .filter((r) => r.date === shopDate && r.price_check === 'hit' && r.in_stock === '1' && bars[r.product_id])
    .map((r) => ({ bar: bars[r.product_id], p: Number(r.price_grosze), date: r.date, at: r.fetched_at_utc }))
    .sort((a, b) => a.p / a.bar.weight_g - b.p / b.bar.weight_g);
}

function build(productsObj, priceRows, spotRows) {
  const bars = {}; // pojedyncze sztabki ze sklepu
  for (const p of Object.values(productsObj)) {
    bars[String(p.id)] = { ...p, id: String(p.id), producer: p.producer || HOUSE };
  }
  const { products, series } = cheapestByWeight(bars, priceRows);
  let lastFetched = '';
  let lastSource = '';
  for (const r of priceRows) {
    if (r.fetched_at_utc > lastFetched) {
      lastFetched = r.fetched_at_utc;
      lastSource = r.price_check === 'www' ? 'www.mennica.com.pl' : 'sklep Mennicy';
    }
  }
  const allDates = [...new Set(priceRows.map((r) => r.date))].sort();
  const spot = new Map();
  for (const r of spotRows) {
    spot.set(r.date, {
      gold: Number(r.gold_usd_oz) || null,
      silver: Number(r.silver_usd_oz) || null,
      usd: Number(r.usd_pln) || null,
      when: r.quote_time,
    });
  }
  const first = allDates[0];
  const last = allDates[allDates.length - 1];
  // Pierwszy dzień, w którym zapisano też sztabki innych producentów.
  const othersSince = priceRows.reduce((min, r) => {
    const b = bars[r.product_id];
    return b && b.producer !== HOUSE && (!min || r.date < min) ? r.date : min;
  }, '');
  return {
    bars,
    hits: last ? currentHits(bars, priceRows, last) : [],
    othersSince,
    products,
    series,
    spot,
    readDates: allDates,
    days: first ? calendar(first, last) : [],
    first,
    last,
    lastFetched,
    lastSource,
  };
}

// Dane demonstracyjne: losowy spacer zaczepiony o prawdziwe ostatnie ceny.
function makeDemo(real) {
  const days = 180;
  const last = real.last || new Date().toISOString().slice(0, 10);
  const dates = calendar(addDays(last, -(days - 1)), last);
  let seed = 7;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const walk = (vol) => {
    const f = [1];
    for (let i = 1; i < dates.length; i++) f.push(f[i - 1] * (1 + (rnd() - 0.48) * vol));
    const end = f[f.length - 1];
    return f.map((x) => x / end);
  };
  const fac = { zloto: walk(0.012), srebro: walk(0.02) };
  const priceRows = [];
  const spotRows = [];
  const lastSpot = real.spot.get(real.last) || { gold: 3786.82, silver: 46.23, usd: 4.10925 };
  const lastOffers = {};
  for (const m of Object.values(real.series)) for (const day of m.values()) for (const o of day.offers) lastOffers[o.bar.id] = o;
  dates.forEach((d, i) => {
    for (const p of Object.values(real.bars)) {
      const lp = lastOffers[p.id];
      if (!lp) continue;
      const price = Math.round((lp.p * fac[p.metal][i]) / 500) * 500;
      const inStock = rnd() > 0.03 ? lp.s : !lp.s;
      priceRows.push({ date: d, fetched_at_utc: d + 'T10:05:00Z', product_id: p.id, sku: p.sku, price_grosze: String(price), in_stock: inStock ? '1' : '0' });
    }
    spotRows.push({
      date: d,
      gold_usd_oz: String(lastSpot.gold * fac.zloto[i] * (0.99 + rnd() * 0.02)),
      silver_usd_oz: String(lastSpot.silver * fac.srebro[i] * (0.99 + rnd() * 0.02)),
      usd_pln: String(lastSpot.usd),
      quote_time: d + ' 23:57:30',
    });
  });
  // Przykładowy hit, żeby pasek było widać w podglądzie.
  const oz = priceRows.find((r) => r.date === last && real.bars[r.product_id].metal === 'zloto' && Math.abs(real.bars[r.product_id].weight_g - GRAMS_PER_OZ) < 0.01);
  if (oz) priceRows.push({ ...oz, price_grosze: String(Math.round((oz.price_grosze * 0.95) / 500) * 500), price_check: 'hit', in_stock: '1' });
  return build(real.bars, priceRows, spotRows);
}

// ------------------------------------------------------------ obliczenia

function productsOf(metal) {
  return Object.values(D.products)
    .filter((p) => p.metal === metal && D.series[p.id])
    .sort((a, b) => a.weight_g - b.weight_g);
}
function entries(id) {
  const m = D.series[id];
  return m ? [...m.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)) : [];
}
function latest(id) {
  const e = entries(id);
  return e.length ? { date: e[e.length - 1][0], ...e[e.length - 1][1] } : null;
}
function atOrBefore(id, date) {
  const e = entries(id);
  for (let i = e.length - 1; i >= 0; i--) if (e[i][0] <= date) return { date: e[i][0], ...e[i][1] };
  return null;
}
function change(id, days) {
  const e = entries(id);
  if (e.length < 2) return null;
  const now = e[e.length - 1];
  let base;
  if (days === 'prev') base = e[e.length - 2];
  else if (days === 'start') base = e[0];
  else {
    const target = addDays(now[0], -days);
    if (e[0][0] > target) return null; // za krótka historia
    for (let i = e.length - 1; i >= 0; i--) if (e[i][0] <= target) { base = e[i]; break; }
  }
  if (!base) return null;
  const abs = now[1].p - base[1].p;
  const wasProducer = base[1].bar.producer !== now[1].bar.producer ? base[1].bar.producer : '';
  return { abs, pct: abs / base[1].p, from: base[0], wasProducer };
}
function perGram(p, grosze) {
  return grosze / 100 / p.weight_g;
}
function spotAtOrBefore(date) {
  let best = null;
  for (const [d, v] of D.spot) if (d <= date && (!best || d > best[0])) best = [d, v];
  return best ? best[1] : null;
}
function premium(p, date, grosze) {
  // Notowanie z tego samego dnia: przy ręcznym wpisie bez notowania (19.12.2026)
  // starsze notowanie dałoby fałszywy narzut.
  const s = D.spot.get(date);
  if (!s || !s.usd) return null;
  const usdOz = p.metal === 'zloto' ? s.gold : s.silver;
  if (!usdOz) return null;
  const metalValue = (p.weight_g / GRAMS_PER_OZ) * usdOz * s.usd;
  return grosze / 100 / metalValue - 1;
}

// Odkup wg kalkulatora ze stron odkupu Mennicy: notowanie USD/oz / 31,1035 × USD/PLN × (1 − potrącenie).
// Od 1.10.2026 potrącenie wynosi 2,5% dla złota i 5% dla srebra.
const BUYBACK = { zloto: 0.975, srebro: 0.95 };
const MENNICA_G_PER_OZ = 31.1035;
function buyback(p, date) {
  const s = spotAtOrBefore(date);
  if (!s || !s.usd) return null;
  const usdOz = p.metal === 'zloto' ? s.gold : s.silver;
  if (!usdOz) return null;
  return { g: Math.round((usdOz / MENNICA_G_PER_OZ) * s.usd * BUYBACK[p.metal] * p.weight_g * 100), when: s.when };
}
// Odkup z notowania z dokładnie tego dnia (na wykresie), w groszach.
function buybackOn(p, date) {
  const s = D.spot.get(date);
  if (!s || !s.usd) return null;
  const usdOz = p.metal === 'zloto' ? s.gold : s.silver;
  if (!usdOz) return null;
  return Math.round((usdOz / MENNICA_G_PER_OZ) * s.usd * BUYBACK[p.metal] * p.weight_g * 100);
}
function fmtQuoteTime(q) {
  const m = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2})/.exec(q || '');
  return m ? `${fmtDate(m[1])}, ${m[2]}` : q;
}

// ------------------------------------------------------------ kolory i motyw

function cssVar(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}
function slotColor(slot) {
  return cssVar(SLOT_VARS[slot]);
}
// Pionowy gradient z koloru serii do przezroczystości (pod wykresem liniowym).
function fade(color, top, bottom) {
  if (!window.echarts) return color;
  return new echarts.graphic.LinearGradient(0, 0, 0, 1, [
    { offset: 0, color: withAlpha(color, top) },
    { offset: 1, color: withAlpha(color, bottom) },
  ]);
}
function withAlpha(hex, a) {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) return hex;
  const n = parseInt(m[1], 16);
  return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${a})`;
}
function chartChrome() {
  return {
    text: cssVar('--text-primary'),
    text2: cssVar('--text-secondary'),
    grid: cssVar('--grid'),
    axis: cssVar('--axis'),
    surface: cssVar('--surface-1'),
  };
}

const THEMES = ['auto', 'light', 'dark'];
function applyTheme(t) {
  if (t === 'auto') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = t;
  document.getElementById('theme-btn').textContent = 'Motyw: ' + { auto: 'auto', light: 'jasny', dark: 'ciemny' }[t];
}
function currentTheme() {
  return document.documentElement.dataset.theme || 'auto';
}

// ------------------------------------------------------------ wybór serii

function selectedIds() {
  return state.selected[state.metal].map((s) => s.id);
}
function toggleSeries(id) {
  const list = state.selected[state.metal];
  const i = list.findIndex((s) => s.id === id);
  if (i >= 0) {
    if (list.length === 1) return; // zostaw przynajmniej jedną
    list.splice(i, 1);
  } else {
    if (list.length >= MAX_SERIES) {
      const hint = document.getElementById('chips-hint');
      hint.textContent = `Na wykresie mieści się najwyżej ${MAX_SERIES} sztabek. Odznacz którąś, żeby dodać nową.`;
      return;
    }
    const used = new Set(list.map((s) => s.slot));
    let slot = 0;
    while (used.has(slot)) slot++;
    list.push({ id, slot });
  }
  renderChips();
  renderLine();
  renderPremium();
}

// ------------------------------------------------------------ renderowanie

function fmtTime(utc) {
  return new Date(utc).toLocaleTimeString('pl-PL', { timeZone: 'Europe/Warsaw', hour: '2-digit', minute: '2-digit' });
}
const NO_HITS_TITLE = 'Cena ze strony www.mennica.com.pl, która nie pokazuje hitów cenowych. W sklepie może być taniej.';
function noHits(v) {
  return v.www ? `<a class="sku" href="${esc(v.bar.www_url)}" target="_blank" rel="noopener" title="${NO_HITS_TITLE}">bez hitów, z godz. ${fmtTime(v.at)} ↗</a>` : '';
}

function renderHits() {
  const el = document.getElementById('hits');
  el.hidden = !D.hits.length;
  if (!D.hits.length) return;
  const items = D.hits.map((h) => `<a href="${esc(h.bar.url)}" target="_blank" rel="noopener">${h.bar.metal === 'zloto' ? 'Złoto' : 'Srebro'} ${esc(h.bar.producer)} ${esc(h.bar.label)} <b>${fmtGrosze(h.p)}</b> ↗</a>`);
  el.innerHTML = `<span class="hits-title">Sprawdź hity cenowe!</span>${items.join('')}<span class="hits-when">odczyt ze sklepu: ${fmtDate(D.hits[0].date)}, godz. ${fmtTime(D.hits[0].at)}</span>`;
}

function renderSourceLinks() {
  document.getElementById('www-links').innerHTML = Object.values(D.bars).filter((b) => b.www_url && !isCast(b)).sort((a, b) => a.weight_g - b.weight_g)
    .map((p) => `<a href="${esc(p.www_url)}" target="_blank" rel="noopener">${esc(p.label)}</a>`).join(', ');
}

function renderSubtitle() {
  const el = document.getElementById('subtitle');
  if (!D.first) {
    el.textContent = 'Brak danych. Pierwszy odczyt pojawi się po najbliższym uruchomieniu skryptu.';
    return;
  }
  const n = D.readDates.length;
  let when = '';
  if (D.lastFetched) {
    const t = new Date(D.lastFetched);
    when = t.toLocaleString('pl-PL', { timeZone: 'Europe/Warsaw', day: 'numeric', month: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  }
  el.textContent = `Ceny Mennicy, jedna na dzień. Historia od ${fmtDate(D.first)}: ${n} ${n === 1 ? 'odczyt' : n < 5 ? 'odczyty' : 'odczytów'}. Ostatni odczyt: ${when}${D.lastSource ? ` (${D.lastSource})` : ''}.`;
}

function tile(k, v, s, cls = '') {
  return `<div class="tile${cls ? ' ' + cls : ''}"><div class="k">${k}</div><div class="v">${v}</div>${s ? `<div class="s">${s}</div>` : ''}</div>`;
}
function changeTile(title, c) {
  if (!c) return tile(title, '—', 'za krótka historia', 'flat');
  const cls = c.abs > 0 ? 'up' : c.abs < 0 ? 'down' : 'flat';
  return tile(title, arrow(c.abs) + (c.abs > 0 ? '+' : '') + fmtGrosze(c.abs), `${fmtPct(c.pct, 2)} od ${fmtDate(c.from)}${c.wasProducer ? `<br>wtedy: ${esc(c.wasProducer)}` : ''}`, cls);
}

// Kafelek z najniższą i najwyższą ceną: obie wartości z podpisem i datą (wcześniej podpis miała tylko najwyższa).
function minMaxTile(id) {
  const e = entries(id);
  let lo = e[0], hi = e[0];
  for (const x of e) {
    if (x[1].p < lo[1].p) lo = x;
    if (x[1].p >= hi[1].p) hi = x;
  }
  const col = (label, x) => `<div class="mm-col"><div class="mm-k">${label}</div><div class="mm-v">${fmtGrosze(x[1].p)}</div><div class="mm-d">${fmtDate(x[0])}</div></div>`;
  return `<div class="tile accent minmax"><div class="k">Najniższa i najwyższa cena</div><div class="mm-split">${col('najniższa', lo)}${col('najwyższa', hi)}</div></div>`;
}

function renderTiles() {
  const el = document.getElementById('tiles');
  const p = D.products[state.featured[state.metal]] || productsOf(state.metal)[0];
  if (!p) { el.innerHTML = ''; return; }
  const l = latest(p.id);
  const e = entries(p.id).map(([, v]) => v.p);
  const prem = premium(p, l.date, l.p);
  const bb = buyback(p, l.date);
  const others = l.offers.slice(1).filter((o) => o.s);
  const othersTxt = others.length ? `<br>Inne dostępne: ${others.map((o) => `${esc(o.bar.producer)} ${fmtGrosze(o.p)}`).join(', ')}` : '';
  const hero = `<div class="tile hero-tile${p.metal === 'srebro' ? ' silver' : ''}">
      <div class="k">Sztabka ${METAL_GEN[p.metal]} ${esc(p.display)}</div>
      <div class="hero-split">
        <div><div class="hk">Cena standardowa</div><div class="v">${fmtGrosze(l.p)}</div></div>
        <div class="bb"><div class="hk">Mennica odkupi za</div><div class="v">${bb ? fmtGrosze(bb.g) : '—'}</div></div>
      </div>
      <div class="s">${fmtNum(perGram(p, l.p))} zł za gram · ${stockPill(l.s)} · ${fmtDate(l.date)}${l.www ? `, godz. ${fmtTime(l.at)}` : ''}<br>Producent: <b>${esc(l.bar.producer)}</b>${othersTxt}${l.www ? `<br>Źródło: <a href="${esc(l.bar.www_url)}" target="_blank" rel="noopener">www.mennica.com.pl ↗</a>. W sklepie może być taniej, jeśli sztabka jest hitem cenowym albo ma ją inny producent.` : ''}</div>
    </div>`;
  const gap = bb ? l.p - bb.g : null;
  el.innerHTML = [
    hero,
    bb ? tile('Kupno a odkup', `−${fmtGrosze(gap)}`, `tyle tracisz, kupując i od razu sprzedając (${fmtPct(-gap / l.p, 1)})<br>notowanie z ${esc(fmtQuoteTime(bb.when))}`, 'accent buyback-tile') : '',
    changeTile('Od poprzedniego odczytu', change(p.id, 'prev')),
    changeTile('7 dni', change(p.id, 7)),
    changeTile('30 dni', change(p.id, 30)),
    changeTile(`Od początku`, change(p.id, 'start')),
    minMaxTile(p.id),
    tile('Narzut ponad kruszec', prem == null ? '—' : fmtPct(prem, 1, false), prem == null ? 'brak notowania' : 'cena sztabki vs wartość metalu', 'accent'),
  ].join('');
}

function renderChips() {
  const el = document.getElementById('chips');
  const sel = state.selected[state.metal];
  el.innerHTML = productsOf(state.metal).map((p) => {
    const s = sel.find((x) => x.id === p.id);
    const l = latest(p.id);
    const dot = s ? `background:${slotColor(s.slot)};border-color:${slotColor(s.slot)}` : '';
    return `<button type="button" class="chip${s ? ' on' : ''}${l && !l.s ? ' oos' : ''}" data-id="${p.id}" aria-pressed="${!!s}" title="Cena standardowa: ${esc(l.bar.producer)} (SKU ${esc(l.bar.sku)})${l && !l.s ? ', brak na stanie' : ''}"><span class="dot" style="${dot}"></span>${esc(p.display)}${l && !l.s ? '<span class="oos-mark" aria-hidden="true"></span>' : ''}</button>`;
  }).join('');
}

function rangeDays() {
  // Tylko dni z odczytem: dzień bez odczytu (np. 18.12.2026) nie zajmuje miejsca na osi.
  if (!state.range) return D.readDates;
  const from = addDays(D.last, -(state.range - 1));
  return D.readDates.filter((d) => d >= from);
}

function valueFor(p, v, base) {
  if (state.mode === 'perg') return perGram(p, v.p);
  if (state.mode === 'pct') return base ? (v.p / base - 1) * 100 : null;
  return v.p / 100;
}
function axisFmt(val) {
  if (state.mode === 'pct') return fmtNum(val, 1) + '%';
  return fmtNum(val, state.mode === 'perg' && val < 100 ? 2 : 0);
}
function tooltipVal(p, v, base) {
  const parts = [];
  if (state.mode === 'pln') parts.push(fmtGrosze(v.p));
  if (state.mode === 'perg') parts.push(`${fmtNum(perGram(p, v.p))} zł/g`, fmtGrosze(v.p));
  if (state.mode === 'pct') parts.push(base ? fmtPct(v.p / base - 1, 2) : '—', fmtGrosze(v.p));
  parts.push(esc(v.bar.producer));
  if (v.www) parts.push('bez hitów');
  if (!v.s) parts.push('brak na stanie');
  return parts.join(' · ');
}

function baseLine(c, opts) {
  return {
    animationDuration: 300,
    textStyle: { fontFamily: 'system-ui, -apple-system, "Segoe UI", sans-serif', color: c.text2 },
    grid: { left: 8, right: opts.rightPad || 24, top: opts.legend ? 40 : 16, bottom: opts.bottom || 8, containLabel: true },
    tooltip: {
      trigger: 'axis',
      axisPointer: { type: 'line', lineStyle: { color: c.axis } },
      backgroundColor: c.surface,
      borderColor: c.grid,
      textStyle: { color: c.text, fontSize: 13 },
    },
    legend: opts.legend
      ? { show: true, type: 'scroll', top: 0, left: 0, icon: 'circle', itemWidth: 10, itemHeight: 10, textStyle: { color: c.text2 }, inactiveColor: c.grid }
      : { show: false },
  };
}

function renderLine() {
  const el = document.getElementById('line-chart');
  if (!window.echarts) { el.textContent = 'Nie udało się wczytać biblioteki wykresów.'; return; }
  const c = chartChrome();
  const days = rangeDays();
  const sel = state.selected[state.metal];
  const single = sel.length === 1;
  const title = { pln: 'Cena w czasie', perg: 'Cena za gram w czasie', pct: 'Zmiana ceny od początku zakresu' }[state.mode];
  document.getElementById('chart-title').textContent = single ? `${title}: ${D.products[sel[0].id].display}` : title;

  const series = sel.map(({ id, slot }) => {
    const p = D.products[id];
    const m = D.series[id];
    const firstInRange = days.map((d) => m.get(d)).find(Boolean);
    const base = firstInRange ? firstInRange.p : null;
    const color = slotColor(slot);
    return {
      name: p.display,
      type: 'line',
      color,
      lineStyle: { width: 1.5, color },
      showSymbol: days.length <= 45,
      symbol: 'circle',
      symbolSize: 4,
      itemStyle: { color, borderWidth: 0 },
      connectNulls: true,
      // Na telefonie dotknięcie wykresu nie przygasza pozostałych linii.
      emphasis: { focus: NARROW.matches ? 'none' : 'series' },
      areaStyle: single ? { color: fade(color, 0.32, 0.02) } : undefined,
      endLabel: !NARROW.matches && sel.length >= 2 && sel.length <= 4 ? { show: true, formatter: '{a}', color: c.text2, fontSize: 12 } : { show: false },
      data: days.map((d) => {
        const v = m.get(d);
        return { value: [d, v ? valueFor(p, v, base) : null], raw: v || null, base };
      }),
    };
  });

  // Cena odkupu (przerywana linia w kolorze sztabki), z notowania z tego samego dnia.
  if (state.mode !== 'pct') {
    for (const { id, slot } of sel) {
      const p = D.products[id];
      // Jedna sztabka: wyraźny niebieski; kilka: kolor sztabki, żeby było wiadomo, czyj to odkup.
      const color = single ? '#2f6fb5' : slotColor(slot);
      series.push({
        name: `${p.display} · odkup`,
        type: 'line',
        color,
        z: 5,
        lineStyle: { width: 1.5, color },
        symbol: 'circle',
        symbolSize: 4,
        showSymbol: days.length <= 45,
        itemStyle: { color, borderWidth: 0 },
        connectNulls: true,
        emphasis: { focus: NARROW.matches ? 'none' : 'series' },
        data: days.map((d) => {
          const bb = buybackOn(p, d);
          const val = bb == null ? null : state.mode === 'perg' ? perGram(p, bb) : bb / 100;
          return { value: [d, val], bb };
        }),
      });
    }
  }

  const narrow = NARROW.matches;
  // Na telefonie przy kilku sztabkach legendę zastępują kolorowe kropki na przyciskach sztabek i pasek nad wykresem.
  const legend = narrow ? single && state.mode !== 'pct' : !single || state.mode !== 'pct';
  const endLabels = !narrow && sel.length >= 2 && sel.length <= 4;
  const opt = baseLine(c, { legend, rightPad: endLabels ? 110 : narrow ? 12 : 24, bottom: days.length > 60 ? 48 : 8 });
  opt.tooltip.confine = true;
  if (narrow) opt.tooltip.showContent = false;
  readouts.line = (i) => fillLineReadout(days, sel, i);
  readouts.line(days.length - 1);
  if (single && opt.legend.show) opt.legend.formatter = (n) => (n.endsWith(' · odkup') ? 'Odkup w Mennicy' : 'Cena w sklepie');
  opt.tooltip.formatter = (items) => {
    if (!items.length) return '';
    const d = items[0].value[0];
    const rows = items.map((it) => {
      const p = Object.values(D.products).find((x) => x.display === it.seriesName && x.metal === state.metal);
      const raw = it.data.raw;
      if ('bb' in it.data) {
        const txt = it.data.bb == null ? 'brak notowania' : fmtGrosze(it.data.bb);
        return `<div style="display:flex;gap:8px;align-items:center"><span style="width:10px;border-top:2px dashed ${it.color};display:inline-block"></span><span>${esc(it.seriesName)}</span><b style="margin-left:auto;padding-left:12px">${txt}</b></div>`;
      }
      return `<div style="display:flex;gap:8px;align-items:center"><span style="width:10px;height:10px;border-radius:50%;background:${it.color};display:inline-block"></span><span>${esc(it.seriesName)}</span><b style="margin-left:auto;padding-left:12px">${raw ? tooltipVal(p, raw, it.data.base) : 'brak odczytu'}</b></div>`;
    });
    return `<div style="margin-bottom:4px">${fmtDate(d)}</div>${rows.join('')}`;
  };
  opt.xAxis = {
    type: 'category',
    data: days,
    boundaryGap: false,
    axisLine: { lineStyle: { color: c.axis } },
    axisTick: { show: false },
    axisLabel: { color: c.text2, hideOverlap: true, formatter: (v) => `${Number(v.slice(8, 10))}.${v.slice(5, 7)}` },
    splitLine: { show: false },
  };
  opt.yAxis = {
    type: 'value',
    scale: state.mode !== 'pct',
    axisLabel: { color: c.text2, formatter: axisFmt },
    splitLine: { lineStyle: { color: c.grid } },
  };
  if (days.length > 60) {
    opt.dataZoom = [{ type: 'slider', height: 22, bottom: 8, borderColor: c.grid, fillerColor: withAlpha(slotColor(0), 0.18), dataBackground: { lineStyle: { color: c.axis }, areaStyle: { color: c.grid } }, handleStyle: { color: slotColor(0), borderColor: slotColor(0) }, moveHandleStyle: { color: slotColor(0) }, textStyle: { color: c.text2 }, labelFormatter: (v, str) => fmtDate(str) }];
  }
  opt.series = series;
  charts.line.setOption(opt, true);
}

// Pasek nad wykresem (telefon): data i ceny ze sklepu oraz odkupu dla każdej zaznaczonej sztabki.
function fillLineReadout(days, sel, i) {
  const el = document.getElementById('line-readout');
  const d = days[i];
  if (!el || !d) return;
  const withBb = state.mode !== 'pct';
  const short = (p, g) => (state.mode === 'perg' ? `${fmtNum(perGram(p, g))} zł/g` : fmtGrosze(g));
  const rows = sel.map(({ id, slot }) => {
    const p = D.products[id];
    const m = D.series[id];
    const v = m.get(d);
    let shop = 'brak odczytu';
    if (v && state.mode === 'pct') {
      const first = days.map((x) => m.get(x)).find(Boolean);
      shop = first ? fmtPct(v.p / first.p - 1, 2) : '—';
    } else if (v) shop = short(p, v.p);
    const bb = withBb ? buybackOn(p, d) : null;
    const name = sel.length === 1 ? (withBb ? 'Sklep' : esc(p.display)) : esc(p.display);
    const oos = v && !v.s ? ' <span class="ro-oos">brak na stanie</span>' : '';
    if (sel.length === 1 && withBb) {
      const color = slotColor(slot);
      const gap = v && bb != null ? `<div class="ro-row ro-gap"><span>Różnica</span><b>−${fmtGrosze(v.p - bb)} (${fmtPct(-(v.p - bb) / v.p, 1)})</b></div>` : '';
      return `<div class="ro-row"><span><i class="ro-dot" style="background:${color}"></i>${v && v.www ? 'Mennica (bez hitów)' : `Sklep${v ? ` (${esc(v.bar.producer)})` : ''}`}${oos}</span><b>${shop}</b></div>
        <div class="ro-row"><span><i class="ro-dash"></i>Odkup</span><b>${bb == null ? 'brak notowania' : short(p, bb)}</b></div>${gap}`;
    }
    return `<div class="ro-row${withBb ? ' ro-3' : ''}"><span><i class="ro-dot" style="background:${slotColor(slot)}"></i>${name}${oos}</span><b>${shop}</b>${withBb ? `<span class="ro-bb">${bb == null ? '—' : short(p, bb)}</span>` : ''}</div>`;
  });
  const head = sel.length > 1 && withBb ? '<div class="ro-row ro-3 ro-head"><span></span><span>sklep</span><span>odkup</span></div>' : '';
  const lastTag = i === days.length - 1 ? '<span class="ro-tag">ostatni odczyt</span>' : '';
  el.innerHTML = `<div class="ro-date">${fmtDate(d)} ${lastTag}</div>${head}${rows.join('')}`;
}

function renderTable() {
  const tbody = document.querySelector('#bars-table tbody');
  const last30 = calendar(addDays(D.last, -29), D.last);
  const rows = productsOf(state.metal).map((p) => {
    const l = latest(p.id);
    const c1 = change(p.id, 'prev');
    return { p, l, c1, perg: perGram(p, l.p), prem: premium(p, l.date, l.p) };
  });
  const k = state.sort.key;
  const val = (r) => ({ weight: r.p.weight_g, price: r.l.p, perg: r.perg, d1: r.c1 ? r.c1.pct : -Infinity, premium: r.prem ?? -Infinity, stock: r.l.s ? 1 : 0 }[k]);
  rows.sort((a, b) => (val(a) - val(b)) * (state.sort.asc ? 1 : -1) || a.p.weight_g - b.p.weight_g);

  tbody.innerHTML = rows.map(({ p, l, c1, perg, prem }) => {
    const strip = last30.map((d) => {
      const v = D.series[p.id].get(d);
      const cls = !v ? 'none' : v.s ? 'on' : '';
      const t = `${fmtDate(d)}: ${!v ? 'brak odczytu' : v.s ? 'na stanie' : 'brak na stanie'}`;
      return `<i class="${cls}" title="${t}"></i>`;
    }).join('');
    const ch = c1 ? `${arrow(c1.abs)}${fmtPct(c1.pct, 2)}` : '—';
    return `<tr data-id="${p.id}" class="${state.featured[state.metal] === p.id ? 'featured' : ''}">
      <td>${esc(p.label)} <span class="sku">${esc(l.bar.producer)} · SKU ${esc(l.bar.sku)}</span></td>
      <td class="num">${fmtGrosze(l.p)}${l.www ? `<br>${noHits(l)}` : ''}${l.date === D.last ? '' : `<br><span class="sku">z ${fmtDate(l.date)}</span>`}</td>
      <td class="num">${fmtNum(perg)}</td>
      <td class="num${c1 && c1.abs > 0 ? ' up' : c1 && c1.abs < 0 ? ' down' : ''}" title="${c1 ? `${fmtGrosze(c1.abs)} od ${fmtDate(c1.from)}` : 'za krótka historia'}">${ch}</td>
      <td class="num">${prem == null ? '—' : fmtPct(prem, 1, false)}</td>
      <td>${stockPill(l.s, true)}</td>
      <td><span class="strip" aria-label="Dostępność w ostatnich 30 dniach">${strip}</span></td>
      <td><a href="${esc(l.bar.url)}" target="_blank" rel="noopener" class="small shop-link">sklep ↗</a></td>
    </tr>`;
  }).join('');

  document.querySelectorAll('#bars-table th[data-sort]').forEach((th) => {
    th.classList.toggle('sorted', th.dataset.sort === k);
    th.classList.toggle('asc', th.dataset.sort === k && state.sort.asc);
  });
}

function renderPerGram() {
  const el = document.getElementById('perg-chart');
  if (!window.echarts) { el.textContent = 'Nie udało się wczytać biblioteki wykresów.'; return; }
  const c = chartChrome();
  const color = state.metal === 'srebro'
    ? new echarts.graphic.LinearGradient(0, 0, 0, 1, [{ offset: 0, color: '#e9edf3' }, { offset: 1, color: '#8a94a5' }])
    : new echarts.graphic.LinearGradient(0, 0, 0, 1, [{ offset: 0, color: '#ffe48a' }, { offset: 0.5, color: '#e6b432' }, { offset: 1, color: '#a8740c' }]);
  const ps = productsOf(state.metal);
  const data = ps.map((p) => {
    const l = latest(p.id);
    return {
      name: p.display,
      value: Number(perGram(p, l.p).toFixed(2)),
      p, l,
      itemStyle: { color, opacity: l.s ? 1 : 0.3, borderRadius: [6, 6, 0, 0], borderColor: l.s ? 'transparent' : cssVar('--stock-off'), borderWidth: l.s ? 0 : 1.5, borderType: 'dashed' },
    };
  });
  const inStock = data.filter((d) => d.l.s);
  const note = document.getElementById('perg-note');
  if (inStock.length >= 2) {
    const a = inStock[0];
    const b = inStock[inStock.length - 1];
    note.textContent = `Najmniejsza dostępna sztabka (${a.p.display}) kosztuje ${fmtNum(a.value)} zł za gram, największa (${b.p.display}) ${fmtNum(b.value)} zł. Blade słupki z czerwoną ramką to sztabki, których teraz nie ma na stanie.`;
  } else {
    note.textContent = 'Blade słupki z czerwoną ramką to sztabki, których teraz nie ma na stanie.';
  }
  charts.perg.setOption({
    animationDuration: 300,
    textStyle: { fontFamily: 'system-ui, -apple-system, "Segoe UI", sans-serif', color: c.text2 },
    grid: { left: 8, right: 8, top: 16, bottom: 8, containLabel: true },
    tooltip: {
      trigger: 'item',
      backgroundColor: c.surface,
      borderColor: c.grid,
      textStyle: { color: c.text, fontSize: 13 },
      formatter: (it) => `${esc(it.data.p.display)} · ${esc(it.data.l.bar.producer)}<br><b>${fmtNum(it.value)} zł za gram</b><br>${fmtGrosze(it.data.l.p)} · ${it.data.l.s ? 'na stanie' : 'brak na stanie'}`,
    },
    xAxis: {
      type: 'category',
      data: data.map((d) => d.name),
      axisLine: { lineStyle: { color: c.axis } },
      axisTick: { show: false },
      axisLabel: { color: c.text2, rotate: data.length > 8 ? 40 : 0, interval: 0, fontSize: 11 },
    },
    yAxis: { type: 'value', axisLabel: { color: c.text2, formatter: (v) => fmtNum(v, 0) }, splitLine: { lineStyle: { color: c.grid } } },
    series: [{ type: 'bar', data, barMaxWidth: 28, barCategoryGap: '25%' }],
  }, true);
}

function renderPremium() {
  const el = document.getElementById('premium-chart');
  if (!window.echarts) { el.textContent = 'Nie udało się wczytać biblioteki wykresów.'; return; }
  const c = chartChrome();
  const days = rangeDays();
  const sel = state.selected[state.metal];
  const s = spotAtOrBefore(D.last);
  const note = document.getElementById('premium-note');
  if (!s) {
    note.textContent = 'Brak notowań kruszcu.';
  } else {
    const usdOz = state.metal === 'zloto' ? s.gold : s.silver;
    note.textContent = `Ostatnie notowanie ze stron Mennicy: ${fmtNum(usdOz)} USD/oz, USD/PLN ${fmtNum(s.usd, 4)} (z ${s.when}). ` +
      (state.metal === 'srebro' ? 'W cenie srebra jest 23% VAT, więc narzut nie spadnie poniżej ok. 23%.' : 'Złoto inwestycyjne jest zwolnione z VAT.') +
      ' Wykres pokazuje sztabki zaznaczone na wykresie głównym.';
  }
  const series = sel.map(({ id, slot }) => {
    const p = D.products[id];
    const color = slotColor(slot);
    return {
      name: p.display,
      type: 'line',
      color,
      lineStyle: { width: 2, color },
      showSymbol: days.length <= 45,
      symbol: 'circle',
      symbolSize: 8,
      itemStyle: { color, borderColor: c.surface, borderWidth: 2 },
      connectNulls: true,
      data: days.map((d) => {
        const v = D.series[id].get(d);
        const pr = v ? premium(p, d, v.p) : null;
        return [d, pr == null ? null : Number((pr * 100).toFixed(2))];
      }),
    };
  });
  const opt = baseLine(c, { legend: sel.length > 1 && !NARROW.matches });
  opt.tooltip.confine = true;
  if (NARROW.matches) opt.tooltip.showContent = false;
  readouts.premium = (i) => {
    const el = document.getElementById('premium-readout');
    const d = days[i];
    if (!el || !d) return;
    const rows = series.map((s) => {
      const v = s.data[i][1];
      return `<div class="ro-row"><span><i class="ro-dot" style="background:${s.color}"></i>${esc(s.name)}</span><b>${v == null ? '—' : fmtNum(v, 2) + '%'}</b></div>`;
    });
    el.innerHTML = `<div class="ro-date">${fmtDate(d)} ${i === days.length - 1 ? '<span class="ro-tag">ostatni odczyt</span>' : ''}</div>${rows.join('')}`;
  };
  readouts.premium(days.length - 1);
  opt.tooltip.formatter = (items) => {
    if (!items.length) return '';
    const rows = items.map((it) => `<div style="display:flex;gap:8px;align-items:center"><span style="width:10px;height:10px;border-radius:50%;background:${it.color};display:inline-block"></span><span>${esc(it.seriesName)}</span><b style="margin-left:auto;padding-left:12px">${it.value[1] == null ? '—' : fmtNum(it.value[1], 2) + '%'}</b></div>`);
    return `<div style="margin-bottom:4px">${fmtDate(items[0].value[0])}</div>${rows.join('')}`;
  };
  opt.xAxis = {
    type: 'category', data: days, boundaryGap: false,
    axisLine: { lineStyle: { color: c.axis } }, axisTick: { show: false },
    axisLabel: { color: c.text2, hideOverlap: true, formatter: (v) => `${Number(v.slice(8, 10))}.${v.slice(5, 7)}` },
  };
  // Tyle miejsc po przecinku, ile wymaga krok osi: przy wąskim zakresie (np. 9,47–9,51%)
  // zaokrąglenie do całości dawało ten sam podpis na każdej linii.
  const vals = series.flatMap((s) => s.data.map((p) => p[1])).filter((v) => v != null);
  const step = vals.length ? (Math.max(...vals) - Math.min(...vals)) / 5 : 0;
  const yDec = step >= 1 ? 0 : step >= 0.2 ? 1 : 2;
  const yFmt = (v) => fmtNum(v, Math.abs(v - Number(v.toFixed(yDec))) < 1e-9 ? yDec : 2) + '%';
  opt.yAxis = { type: 'value', scale: true, axisLabel: { color: c.text2, formatter: yFmt }, splitLine: { lineStyle: { color: c.grid } } };
  opt.series = series;
  charts.premium.setOption(opt, true);
}

function renderScopeNote() {
  document.getElementById('table-title').textContent = 'Sztabki według gramatury';
  document.getElementById('scope-note').textContent = 'Pokazujemy ceny standardowe, bez hitów cenowych. Sztabek odlewanych nie bierzemy pod uwagę. ' +
    (D.othersSince ? `Innych producentów niż Mennica Polska zapisujemy od ${fmtDate(D.othersSince)}, wcześniejsze ceny dotyczą tylko jej sztabek.`
      : 'Na razie w danych są tylko sztabki Mennicy Polskiej, inni producenci dojdą z najbliższym odczytem ze sklepu.');
}

function renderAll() {
  document.querySelectorAll('.metal-tabs button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.metal === state.metal)));
  document.querySelectorAll('#range-seg button').forEach((b) => b.classList.toggle('on', Number(b.dataset.range) === state.range));
  document.querySelectorAll('#mode-seg button').forEach((b) => b.classList.toggle('on', b.dataset.mode === state.mode));
  renderSubtitle();
  renderScopeNote();
  renderSourceLinks();
  renderHits();
  renderTiles();
  renderChips();
  renderTable();
  if (window.echarts) {
    renderLine();
    renderPerGram();
    renderPremium();
  }
}

// ------------------------------------------------------------ start

let wired = false;
function wire() {
  if (wired) return;
  wired = true;
  document.querySelectorAll('.metal-tabs button').forEach((b) => b.addEventListener('click', () => { state.metal = b.dataset.metal; renderAll(); }));
  document.querySelectorAll('#range-seg button').forEach((b) => b.addEventListener('click', () => { state.range = Number(b.dataset.range); renderAll(); }));
  document.querySelectorAll('#mode-seg button').forEach((b) => b.addEventListener('click', () => { state.mode = b.dataset.mode; renderAll(); }));
  document.getElementById('chips').addEventListener('click', (e) => {
    const b = e.target.closest('.chip');
    if (b) toggleSeries(b.dataset.id);
  });
  document.querySelector('#bars-table tbody').addEventListener('click', (e) => {
    if (e.target.closest('a')) return;
    const tr = e.target.closest('tr[data-id]');
    if (!tr) return;
    state.featured[state.metal] = tr.dataset.id;
    renderTiles();
    renderTable();
    // Przewiń do kafelków (a nie na samą górę strony, nad nagłówek).
    document.querySelector('.metal-tabs').scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  document.querySelectorAll('#bars-table th[data-sort]').forEach((th) => th.addEventListener('click', () => {
    const key = th.dataset.sort;
    state.sort = { key, asc: state.sort.key === key ? !state.sort.asc : true };
    renderTable();
  }));
  document.getElementById('theme-btn').addEventListener('click', () => {
    const next = THEMES[(THEMES.indexOf(currentTheme()) + 1) % THEMES.length];
    applyTheme(next);
    try { localStorage.setItem('theme', next); } catch (_) { /* tryb prywatny */ }
    renderAll();
  });
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { if (currentTheme() === 'auto') renderAll(); });
  window.addEventListener('resize', () => Object.values(charts).forEach((ch) => ch.resize()));
  NARROW.addEventListener('change', () => renderAll());
}

// Wczytuje pliki z danymi. bust=true dokleja znacznik czasu do adresu, żeby
// ominąć pamięć podręczną przeglądarki i CDN GitHub Pages.
async function loadData(bust) {
  const q = bust ? `?t=${Date.now()}` : '';
  const [prodText, priceText, spotText] = await Promise.all([
    loadText('data/products.json' + q),
    loadText('data/prices.csv' + q),
    loadText('data/spot.csv' + q).catch(() => 'date\n'),
  ]);
  const real = build(JSON.parse(prodText), parseCsv(priceText), parseCsv(spotText));
  return state.demo ? makeDemo(real) : real;
}

function fmtFetched(iso) {
  if (!iso) return '—';
  return new Date(iso).toLocaleString('pl-PL', { timeZone: 'Europe/Warsaw', day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' });
}

// Przycisk „Odśwież dane”: pobiera na nowo opublikowane pliki CSV/JSON.
// Nie uruchamia odczytu ze sklepu, bo to wymagałoby tokenu GitHuba w przeglądarce.
let refreshWired = false;
function wireRefresh() {
  if (refreshWired) return;
  refreshWired = true;
  const btn = document.getElementById('refresh-btn');
  const status = document.getElementById('refresh-status');
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    btn.classList.add('busy');
    status.className = 'refresh-status';
    status.textContent = 'Sprawdzam najnowsze dane…';
    const before = D ? D.lastFetched : '';
    const hadCharts = Object.keys(charts).length > 0;
    try {
      const fresh = await loadData(true);
      D = fresh;
      for (const metal of ['zloto', 'srebro']) {
        const ps = productsOf(metal);
        if (!D.products[state.featured[metal]] || !D.series[state.featured[metal]]) state.featured[metal] = ps[0] ? ps[0].id : null;
        state.selected[metal] = state.selected[metal].filter((s) => D.series[s.id]);
        if (!state.selected[metal].length && state.featured[metal]) state.selected[metal] = [{ id: state.featured[metal], slot: 0 }];
      }
      if (D.first && !hadCharts) { initCharts(); wire(); }
      if (D.first) renderAll(); else renderSubtitle();
      const now = new Date().toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' });
      status.className = 'refresh-status ok';
      status.textContent = D.lastFetched && D.lastFetched !== before
        ? `Wczytano nowy odczyt z ${fmtFetched(D.lastFetched)}.`
        : `Sprawdzono o ${now}. Masz najnowsze dane (odczyt z ${fmtFetched(D.lastFetched)}).`;
    } catch (err) {
      status.className = 'refresh-status err';
      status.textContent = 'Nie udało się pobrać danych: ' + err.message;
    } finally {
      btn.disabled = false;
      btn.classList.remove('busy');
    }
  });
}

function initCharts() {
  if (!window.echarts) return;
  charts.line = echarts.init(document.getElementById('line-chart'));
  charts.perg = echarts.init(document.getElementById('perg-chart'));
  charts.premium = echarts.init(document.getElementById('premium-chart'));
  for (const key of ['line', 'premium']) {
    charts[key].on('updateAxisPointer', (e) => {
      const ax = (e.axesInfo || []).find((a) => a.axisDim === 'x');
      if (ax && readouts[key] && Number.isInteger(ax.value)) readouts[key](ax.value);
    });
  }
}

async function main() {
  let saved = 'auto';
  try { saved = localStorage.getItem('theme') || 'auto'; } catch (_) { /* brak dostępu */ }
  applyTheme(THEMES.includes(saved) ? saved : 'auto');

  try {
    D = await loadData(false);
  } catch (err) {
    document.getElementById('subtitle').textContent = 'Nie udało się wczytać danych: ' + err.message;
    wireRefresh();
    return;
  }
  if (state.demo) document.getElementById('demo-banner').hidden = false;
  wireRefresh();
  if (!D.first) { renderSubtitle(); return; }

  for (const metal of ['zloto', 'srebro']) {
    const ps = productsOf(metal);
    if (!D.products[state.featured[metal]] || !D.series[state.featured[metal]]) state.featured[metal] = ps[0] ? ps[0].id : null;
    if (state.featured[metal]) state.selected[metal] = [{ id: state.featured[metal], slot: 0 }];
  }

  initCharts();
  wire();
  renderAll();
}

main();
