// Ręczny odczyt: ceny skopiowane ze sklepu w przeglądarce, zapis do repozytorium przez API GitHuba.
// Powstało, bo sklep Mennicy odrzuca automaty z części sieci (np. z domu Andrzeja).
'use strict';

const REPO = 'siemasz222/mennica-ceny';
const BRANCH = 'main';
const PRICES_PATH = 'docs/data/prices.csv';
const SPOT_PATH = 'docs/data/spot.csv';
const TOKEN_KEY = 'mennica_gh_token';
const AMT = '(\\d{1,3}(?: \\d{3})*,\\d{2})';

// ------------------------------------------------------------ parsowanie (czyste funkcje, testowane w node)

function normText(t) {
  return t.replace(/[\u00a0\u202f\u2009]/g, ' ').replace(/\s+/g, ' ');
}
function toGrosze(s) {
  return Math.round(parseFloat(s.replace(/ /g, '').replace(',', '.')) * 100);
}
function toNumber(s) {
  return parseFloat(s.replace(/ /g, '').replace(',', '.'));
}
function labelKey(metal, label) {
  return metal + '|' + label.toLowerCase().replace(/[\s()]/g, '');
}
function productSuffix(name) {
  const m = /Mennica Polska\s*[–—-]\s*(.+)$/.exec(name);
  return m ? m[1] : name;
}

// Zwraca [{metal, label, grosze}] dla sztabek Mennicy Polskiej. Przy dwóch kwotach
// z rzędu (cena przekreślona i promocyjna) bierze ostatnią.
function parseBars(text) {
  const t = normText(text);
  const re = new RegExp(
    `Sztabka (Złota|Srebra)\\s*[–—-]\\s*Mennica Polska\\s*[–—-]\\s*(.{1,40}?)\\s+((?:${AMT}\\s*zł\\s*)+)`, 'g');
  const out = [];
  let m;
  while ((m = re.exec(t))) {
    const amounts = m[3].match(new RegExp(AMT, 'g'));
    out.push({ metal: m[1] === 'Złota' ? 'zloto' : 'srebro', label: m[2].trim(), grosze: toGrosze(amounts[amounts.length - 1]) });
  }
  return out;
}

function parseSpot(text) {
  const t = normText(text);
  const num = '(\\d{1,3}(?: \\d{3})*,\\d+|\\d+,\\d+)';
  const gold = new RegExp(`Notowanie złota w USD/t\\.? ?oz\\.?:? ?${num}`, 'i').exec(t);
  const silver = new RegExp(`Notowanie srebra w USD/t\\.? ?oz\\.?:? ?${num}`, 'i').exec(t);
  const usd = /Kurs USD\/PLN:? ?(\d+,\d+)/i.exec(t);
  const when = /kurs z dnia:? ?(\d{4}-\d{2}-\d{2} \d{2}:\d{2}(?::\d{2})?)/i.exec(t);
  if (!usd || (!gold && !silver)) return null;
  return {
    gold: gold ? String(toNumber(gold[1])) : '',
    silver: silver ? String(toNumber(silver[1])) : '',
    usd_pln: String(toNumber(usd[1])),
    quote_time: when ? when[1] : '',
  };
}

// Dopasowuje odczytane ceny do produktów. Przy kilku produktach o tej samej nazwie
// (różne SKU) wybiera przypisanie najbliższe ostatnim znanym cenom.
function matchProducts(found, products, lastPrice) {
  const groups = {};
  for (const p of Object.values(products)) {
    const k = labelKey(p.metal, productSuffix(p.name));
    (groups[k] = groups[k] || []).push(p);
  }
  const byKey = {};
  const unknown = [];
  for (const f of found) {
    const k = labelKey(f.metal, f.label);
    if (!groups[k]) { unknown.push(f); continue; }
    (byKey[k] = byKey[k] || []).push(f.grosze);
  }
  const result = [];
  const warnings = [];
  for (const [k, prices] of Object.entries(byKey)) {
    const prods = groups[k];
    let ps = prices;
    if (ps.length > prods.length) {
      warnings.push(`${prods[0].metal === 'zloto' ? 'Złoto' : 'Srebro'} ${productSuffix(prods[0].name)}: ${ps.length} ceny na ${prods.length} produkt(y), biorę pierwsze. Czy strona nie została wklejona dwa razy?`);
      ps = ps.slice(0, prods.length);
    }
    let best = null;
    const cost = (price, p) => {
      const l = lastPrice[p.id];
      return l ? Math.abs(Math.log(price / l)) : 0;
    };
    const permute = (i, used, acc, c) => {
      if (i === ps.length) { if (!best || c < best.c) best = { c, acc: acc.slice() }; return; }
      for (let j = 0; j < prods.length; j++) {
        if (used.has(j)) continue;
        used.add(j); acc.push(j);
        permute(i + 1, used, acc, c + cost(ps[i], prods[j]));
        used.delete(j); acc.pop();
      }
    };
    permute(0, new Set(), [], 0);
    best.acc.forEach((j, i) => result.push({ product: prods[j], grosze: ps[i] }));
  }
  return { result, unknown, warnings };
}

function parseCsv(text) {
  const lines = text.replace(/\r/g, '').split('\n').filter(Boolean);
  const header = lines[0].split(',');
  return { header, rows: lines.slice(1).map((l) => { const v = l.split(','); const o = {}; header.forEach((h, i) => (o[h] = v[i] ?? '')); return o; }) };
}
function toCsv(header, rows) {
  return [header.join(','), ...rows.map((r) => header.map((h) => r[h] ?? '').join(','))].join('\n') + '\n';
}
function warsawDate(d = new Date()) {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Warsaw' }).format(d);
}

if (typeof module !== 'undefined') {
  module.exports = { parseBars, parseSpot, matchProducts, parseCsv, toCsv, labelKey, productSuffix };
}

// ------------------------------------------------------------ strona

if (typeof document !== 'undefined') {
  const $ = (id) => document.getElementById(id);
  const fmt = (g) => (g / 100).toLocaleString('pl-PL', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' zł';
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  let products = {};
  let lastPrice = {};
  let lastDate = '';
  let pending = null;

  async function loadData() {
    const q = `?t=${Date.now()}`;
    products = await (await fetch('data/products.json' + q)).json();
    const { rows } = parseCsv(await (await fetch('data/prices.csv' + q)).text());
    lastDate = rows.reduce((m, r) => (r.date > m ? r.date : m), '');
    for (const r of rows) lastPrice[r.product_id] = Number(r.price_grosze); // późniejsze nadpisują wcześniejsze
  }

  function render() {
    const text = $('paste').value;
    const found = parseBars(text);
    const spot = parseSpot(text);
    const { result, unknown, warnings } = matchProducts(found, products, lastPrice);
    const today = warsawDate();
    result.sort((a, b) => b.product.metal.localeCompare(a.product.metal) || a.product.weight_g - b.product.weight_g || a.product.id - b.product.id);
    const missing = Object.values(products).filter((p) => !result.some((r) => r.product.id === p.id) && p.last_seen >= lastDate);
    let html = '';
    if (!result.length) {
      html = '<div class="msg err">Nie znalazłem żadnej sztabki Mennicy Polskiej z ceną. Sprawdź, czy skopiowałeś całą stronę z listą sztabek.</div>';
    } else {
      html += `<p>Odczyt z <b>${esc(today)}</b>: ${result.length} sztabek.</p>`;
      html += '<div style="overflow-x:auto"><table><thead><tr><th>Sztabka</th><th class="num">Cena</th><th class="num">Zmiana</th></tr></thead><tbody>';
      for (const r of result) {
        const l = lastPrice[r.product.id];
        const ch = l ? ((r.grosze / l - 1) * 100) : null;
        const big = ch !== null && Math.abs(ch) > 8;
        html += `<tr><td>${r.product.metal === 'zloto' ? 'Złoto' : 'Srebro'} ${esc(r.product.label)}</td>` +
          `<td class="num">${fmt(r.grosze)}</td><td class="num${big ? ' warn' : ''}" title="${l ? 'ostatnio ' + fmt(l) : ''}">${ch !== null ? `${ch >= 0 ? '+' : ''}${ch.toFixed(1).replace('.', ',')}%` : '—'}</td></tr>`;
      }
      html += '</tbody></table></div>';
    }
    if (missing.length) html += `<p class="muted">Bez ceny (pewnie niedostępne w sklepie, zostaną pominięte): ${missing.map((p) => esc(`${p.metal === 'zloto' ? 'złoto' : 'srebro'} ${p.label}`)).join(', ')}.</p>`;
    for (const w of warnings) html += `<p class="warn">${esc(w)}</p>`;
    if (unknown.length) html += `<p class="warn">Nieznane sztabki (pominięte): ${unknown.map((u) => esc(u.label)).join(', ')}.</p>`;
    html += spot
      ? `<p>Notowanie do odkupu: złoto ${esc(spot.gold || '—')} USD/oz, srebro ${esc(spot.silver || '—')} USD/oz, USD/PLN ${esc(spot.usd_pln)}${spot.quote_time ? `, kurs z ${esc(spot.quote_time)}` : ''}.</p>`
      : '<p class="muted">Brak notowania z kalkulatora odkupu: cena odkupu za dziś nie pojawi się na wykresie. Możesz dokleić tekst ze stron odkupu.</p>';
    $('preview-body').innerHTML = html;
    $('preview').hidden = false;
    $('save-card').hidden = !result.length;
    pending = result.length ? { today, result, spot } : null;
    $('save-msg').innerHTML = '';
  }

  function b64encode(str) {
    const bytes = new TextEncoder().encode(str);
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  }
  async function gh(path, opts = {}, accept = 'application/vnd.github+json') {
    const res = await fetch(`https://api.github.com/repos/${REPO}/contents/${path}${opts.method ? '' : `?ref=${BRANCH}&t=${Date.now()}`}`, {
      ...opts,
      headers: { Authorization: `Bearer ${$('token').value.trim()}`, Accept: accept, 'X-GitHub-Api-Version': '2022-11-28', ...(opts.headers || {}) },
    });
    if (!res.ok) {
      const msg = res.status === 401 ? 'klucz jest nieprawidłowy albo wygasł' : res.status === 403 || res.status === 404 ? 'klucz nie ma uprawnienia do zapisu w repozytorium mennica-ceny' : res.status === 409 ? 'plik zmienił się w międzyczasie, spróbuj jeszcze raz' : `błąd ${res.status}`;
      throw new Error(msg);
    }
    return res;
  }
  async function readFile(path) {
    const meta = await (await gh(path)).json();
    const text = await (await gh(path, {}, 'application/vnd.github.raw+json')).text();
    return { sha: meta.sha, text };
  }
  async function writeFile(path, sha, text, message) {
    await gh(path, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ message, content: b64encode(text), sha, branch: BRANCH }) });
  }

  async function save() {
    if (!pending) return;
    const token = $('token').value.trim();
    if (!token) { $('save-msg').innerHTML = '<div class="msg err">Wklej klucz GitHub.</div>'; return; }
    localStorage.setItem(TOKEN_KEY, token);
    const btn = $('save-btn');
    btn.disabled = true;
    $('save-msg').innerHTML = '<div class="msg">Zapisuję…</div>';
    try {
      const { today, result, spot } = pending;
      const fetchedAt = new Date().toISOString().slice(0, 19) + 'Z';
      const pf = await readFile(PRICES_PATH);
      const prices = parseCsv(pf.text);
      if (prices.rows.some((r) => r.date === today)) {
        $('save-msg').innerHTML = `<div class="msg ok">Odczyt z ${esc(today)} już jest w danych (np. z automatu). Niczego nie zmieniam.</div>`;
        return;
      }
      for (const r of result) {
        prices.rows.push({ date: today, fetched_at_utc: fetchedAt, product_id: r.product.id, sku: r.product.sku, price_grosze: r.grosze, in_stock: 1, price_check: 'manual' });
      }
      await writeFile(PRICES_PATH, pf.sha, toCsv(prices.header, prices.rows), `Ręczny odczyt cen z ${today}`);
      let spotNote = '';
      if (spot) {
        const sf = await readFile(SPOT_PATH);
        const s = parseCsv(sf.text);
        s.rows = s.rows.filter((r) => r.date !== today);
        s.rows.push({ date: today, fetched_at_utc: fetchedAt, gold_usd_oz: spot.gold, silver_usd_oz: spot.silver, usd_pln: spot.usd_pln, quote_time: spot.quote_time });
        await writeFile(SPOT_PATH, sf.sha, toCsv(s.header, s.rows), `Ręczne notowanie z ${today}`);
        spotNote = ' i notowanie do odkupu';
      }
      $('save-msg').innerHTML = `<div class="msg ok">Zapisane: ${result.length} cen${spotNote} z ${esc(today)}. Strona z cenami odświeży się za 1–2 minuty.</div>`;
      pending = null;
    } catch (e) {
      $('save-msg').innerHTML = `<div class="msg err">Nie udało się zapisać: ${esc(e.message)}.</div>`;
    } finally {
      btn.disabled = false;
    }
  }

  $('token').value = localStorage.getItem(TOKEN_KEY) || '';
  $('parse-btn').addEventListener('click', render);
  $('clear-btn').addEventListener('click', () => { $('paste').value = ''; $('preview').hidden = true; $('save-card').hidden = true; pending = null; });
  $('save-btn').addEventListener('click', save);
  $('forget-btn').addEventListener('click', () => { localStorage.removeItem(TOKEN_KEY); $('token').value = ''; });
  loadData().catch(() => { $('preview-body').innerHTML = '<div class="msg err">Nie udało się wczytać danych strony.</div>'; });
}
