"""Pobiera ceny sztabek złota i srebra (wszystkich producentów) ze sklepu inwestycje.mennica.com.pl.

Uruchamiany raz dziennie. Dopisuje wiersze do docs/data/prices.csv i docs/data/spot.csv
oraz aktualizuje docs/data/products.json. Używa tylko biblioteki standardowej.

Użycie:
    python scraper/fetch_prices.py            # zwykły dzienny odczyt
    python scraper/fetch_prices.py --force    # nadpisz dzisiejszy odczyt
    python scraper/fetch_prices.py --dry-run  # pobierz i pokaż, nic nie zapisuj
"""

from __future__ import annotations

import argparse
import csv
import html
import io
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

BASE_URL = "https://inwestycje.mennica.com.pl"
CATEGORIES = {160: "zloto", 170: "srebro"}  # Sztabki złota, Sztabki srebra
# Przedstawiamy się wprost. Gdy sklep odmawia (4xx), nie ponawiamy i nie szukamy obejścia.
USER_AGENT = "mennica-ceny/1.0 (prywatny skrypt do sledzenia cen)"
HEADERS = {"User-Agent": USER_AGENT}
TIMEOUT_S = 30
PAUSE_S = 1.5  # przerwa między zapytaniami, żeby nie obciążać sklepu
RETRIES = 3
GRAMS_PER_OZ = 31.1034768

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT / "docs" / "data"
PRICES_CSV = DATA_DIR / "prices.csv"
SPOT_CSV = DATA_DIR / "spot.csv"
PRODUCTS_JSON = DATA_DIR / "products.json"

PRICES_HEADER = ["date", "fetched_at_utc", "product_id", "sku", "price_grosze", "in_stock", "price_check"]
# price_check: "ok", "mismatch", "page_missing", "manual", "www" (cena standardowa z www.mennica.com.pl)
# i "hit" (hit cenowy w sklepie, aplikacja go nie pokazuje).
HIT = "hit"
SPOT_HEADER = ["date", "fetched_at_utc", "gold_usd_oz", "silver_usd_oz", "usd_pln", "quote_time"]

# „Sztabka Złota – Mennica Polska – 1 oz”, „Sztabka Złota – Argor Heraeus – 31,1 g”
BAR_NAME_RE = re.compile(r"^Sztabka (Złota|Srebra)\s+[–—-]\s+(.+?)\s+[–—-]\s+(.+)$")
MULTIPACK_RE = re.compile(r"\d\s*[x×]\s*\d", re.IGNORECASE)  # np. „10 x 1 g”: to nie jest sztabka 1 g
WEIGHT_RE = re.compile(r"(\d+(?:[.,]\d+)?)\s*(g|oz)\b", re.IGNORECASE)
AMOUNT_RE = re.compile(r"(\d{1,3}(?:[   ]\d{3})*,\d{2})")
PRODUCT_PRICE_BLOCK_RE = re.compile(
    r'<div class="product-price"[^>]*>\s*<p class="price">(.*?)</p>', re.DOTALL
)


class FetchError(RuntimeError):
    pass


class ShopRefused(FetchError):
    """Sklep odmówił odczytu (HTTP 401, 403 lub 429). To nie awaria, tylko jego decyzja."""


# ---------------------------------------------------------------- czas


def _last_sunday(year: int, month: int) -> date:
    d = date(year, month + 1, 1) - timedelta(days=1)  # ostatni dzień miesiąca (tylko marzec i październik)
    return d - timedelta(days=(d.weekday() + 1) % 7)


def warsaw_now(now_utc: datetime) -> datetime:
    """Czas w Polsce bez pakietu tzdata (reguła UE: czas letni od ostatniej niedzieli
    marca 01:00 UTC do ostatniej niedzieli października 01:00 UTC)."""
    y = now_utc.year
    dst_start = datetime.combine(_last_sunday(y, 3), datetime.min.time(), timezone.utc) + timedelta(hours=1)
    dst_end = datetime.combine(_last_sunday(y, 10), datetime.min.time(), timezone.utc) + timedelta(hours=1)
    offset = 2 if dst_start <= now_utc < dst_end else 1
    return (now_utc + timedelta(hours=offset)).replace(tzinfo=timezone(timedelta(hours=offset)))


# ---------------------------------------------------------------- HTTP


def http_get(url: str) -> tuple[str, dict]:
    last_err: Exception | None = None
    for attempt in range(1, RETRIES + 1):
        try:
            req = urllib.request.Request(url, headers=HEADERS)
            with urllib.request.urlopen(req, timeout=TIMEOUT_S) as resp:
                body = resp.read().decode("utf-8")
                return body, dict(resp.headers)
        except urllib.error.HTTPError as e:
            if e.code in (401, 403, 429):
                raise ShopRefused(f"{url}: HTTP {e.code}") from e
            last_err = e
        except (urllib.error.URLError, TimeoutError, ConnectionError) as e:
            last_err = e
        if attempt < RETRIES:
            time.sleep(5 * attempt)
    raise FetchError(f"Nie udało się pobrać {url}: {last_err}")


# ---------------------------------------------------------------- parsowanie


@dataclass
class Bar:
    product_id: int
    sku: str
    metal: str  # "zloto" | "srebro"
    producer: str  # np. "Mennica Polska", "Argor Heraeus"
    name: str
    label: str  # np. "1 oz", "250 g (odlewana)"
    weight_g: float
    url: str
    api_price_grosze: int
    in_stock: bool


def parse_weight_g(label: str) -> float:
    m = WEIGHT_RE.search(label)
    if not m:
        raise ValueError(f"Nie rozpoznano masy w: {label!r}")
    value = float(m.group(1).replace(",", "."))
    if m.group(2).lower() == "g" and value == 31.1:  # uncja zapisana w gramach
        return round(GRAMS_PER_OZ, 4)
    return round(value * GRAMS_PER_OZ, 4) if m.group(2).lower() == "oz" else value


def amount_to_grosze(text: str) -> int:
    """'17 035,00' -> 1703500. Bez liczb zmiennoprzecinkowych."""
    zl, gr = re.sub(r"[   ]", "", text).split(",")
    return int(zl) * 100 + int(gr)


def select_bars(api_products: list[dict], metal: str) -> list[Bar]:
    bars = []
    for p in api_products:
        name = html.unescape(p["name"]).strip()
        m = BAR_NAME_RE.match(name)
        if not m:
            continue
        label = re.sub(r"(\d)(g|oz)\b", r"\1 \2", m.group(3).strip())  # "1000g" -> "1000 g"
        if not WEIGHT_RE.search(label) or MULTIPACK_RE.search(label):
            continue
        prices = p["prices"]
        minor = int(prices.get("currency_minor_unit", 2))
        if prices.get("currency_code", "PLN") != "PLN":
            raise FetchError(f"Nieoczekiwana waluta dla {p['id']}: {prices.get('currency_code')}")
        grosze = int(prices["price"]) * 10 ** (2 - minor) if minor <= 2 else int(prices["price"]) // 10 ** (minor - 2)
        bars.append(
            Bar(
                product_id=int(p["id"]),
                sku=str(p.get("sku") or ""),
                metal=metal,
                producer=m.group(2).strip(),
                name=name,
                label=label,
                weight_g=parse_weight_g(label),
                url=p["permalink"].replace("/./", "/"),
                api_price_grosze=grosze,
                in_stock=bool(p.get("is_in_stock")),
            )
        )
    return bars


def parse_product_page_price(page_html: str) -> int | None:
    """Cena widoczna na stronie produktu (blok pod tytułem). Przy promocji bierze cenę po obniżce."""
    m = PRODUCT_PRICE_BLOCK_RE.search(page_html)
    if not m:
        return None
    block = m.group(1)
    ins = re.search(r"<ins[^>]*>(.*?)</ins>", block, re.DOTALL)
    if ins:
        block = ins.group(1)
    text = html.unescape(re.sub(r"<[^>]+>", " ", block))
    a = AMOUNT_RE.search(text)
    return amount_to_grosze(a.group(1)) if a else None


def is_price_hit(page_html: str) -> bool:
    """Czy sztabka ma na zdjęciu etykietę „Hit cenowy”. Samo „Hit cenowy” jest też w menu każdej strony."""
    m = re.search(r'<div class="product-labels">(.*?)</div>', page_html, re.DOTALL)
    return bool(m and re.search(r"hit\s+cenowy", html.unescape(m.group(1)), re.IGNORECASE))


def parse_spot_page(page_html: str) -> dict:
    metal = re.search(r'data-goldprice="([\d.]+)"', page_html)
    usd = re.search(r'data-actualUSD="([\d.]+)"', page_html)
    when = re.search(r"kurs z dnia\s*<b>([^<]+)</b>", page_html)
    if not (metal and usd):
        raise FetchError("Nie znaleziono notowania na stronie odkupu")
    return {
        "usd_oz": metal.group(1),
        "usd_pln": usd.group(1),
        "quote_time": when.group(1).strip() if when else "",
    }


# ---------------------------------------------------------------- pobieranie


def fetch_category(cat_id: int) -> list[dict]:
    out: list[dict] = []
    page = 1
    while True:
        body, headers = http_get(f"{BASE_URL}/wp-json/wc/store/v1/products?category={cat_id}&per_page=100&page={page}")
        items = json.loads(body)
        if not isinstance(items, list):
            raise FetchError(f"API zwróciło nie-listę dla kategorii {cat_id}")
        out.extend(items)
        total_pages = int(headers.get("X-WP-TotalPages") or headers.get("x-wp-totalpages") or 1)
        if page >= total_pages or not items:
            return out
        page += 1
        time.sleep(PAUSE_S)


def collect(log=print) -> tuple[list[Bar], dict[int, tuple[int, str]], dict]:
    bars: list[Bar] = []
    for cat_id, metal in CATEGORIES.items():
        bars.extend(select_bars(fetch_category(cat_id), metal))
        time.sleep(PAUSE_S)
    if not bars:
        raise FetchError("Nie znaleziono żadnej sztabki. Sklep zmienił format?")

    final: dict[int, tuple[int, str]] = {}
    for bar in bars:
        time.sleep(PAUSE_S)
        hit = False
        try:
            page_html, _ = http_get(bar.url)
            page_price = parse_product_page_price(page_html)
            hit = is_price_hit(page_html)
        except ShopRefused:
            raise
        except FetchError as e:
            log(f"  ! {bar.product_id} {bar.label}: {e}")
            page_price = None
        if page_price is None:
            final[bar.product_id] = (bar.api_price_grosze, "page_missing")
        elif page_price != bar.api_price_grosze:
            log(f"  ! {bar.product_id} {bar.label}: strona {page_price} gr, API {bar.api_price_grosze} gr. Zapisuję cenę ze strony.")
            final[bar.product_id] = (page_price, "mismatch")
        else:
            final[bar.product_id] = (page_price, "ok")
        if hit:
            final[bar.product_id] = (final[bar.product_id][0], HIT)

    missing = sum(1 for _, c in final.values() if c == "page_missing")
    if missing > len(bars) / 2:
        raise FetchError(f"Nie odczytano ceny ze strony dla {missing} z {len(bars)} sztabek")

    spot: dict = {}
    for key, path in (("gold", "/odkup-zlota/"), ("silver", "/odkup-srebra/")):
        time.sleep(PAUSE_S)
        try:
            spot[key] = parse_spot_page(http_get(BASE_URL + path)[0])
        except ShopRefused:
            raise
        except FetchError as e:
            log(f"  ! notowanie {key}: {e}")
    return bars, final, spot


# ---------------------------------------------------------------- zapis


def read_csv(path: Path) -> list[dict]:
    if not path.exists():
        return []
    with path.open(encoding="utf-8", newline="") as f:
        return list(csv.DictReader(f))


def write_csv(path: Path, header: list[str], rows: list[dict]) -> None:
    buf = io.StringIO()
    w = csv.DictWriter(buf, fieldnames=header, lineterminator="\n")
    w.writeheader()
    w.writerows(rows)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(buf.getvalue(), encoding="utf-8", newline="")
    os.replace(tmp, path)


def write_json(path: Path, data) -> None:
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    os.replace(tmp, path)


def validate(bars: list[Bar], final: dict[int, tuple[int, str]], previous_count: int) -> None:
    for bar in bars:
        price, _ = final[bar.product_id]
        if price <= 0:
            raise FetchError(f"Cena <= 0 dla {bar.product_id} {bar.label}")
    if previous_count and len(bars) < previous_count / 2:
        raise FetchError(f"Liczba sztabek spadła z {previous_count} do {len(bars)}. Sklep zmienił format?")


def new_hits(bars: list[Bar], final: dict[int, tuple[int, str]], rows: list[dict]) -> list[dict]:
    """Hity, których nie było w poprzednim odczycie sklepu, żeby nie powiadamiać co dzień o tym samym."""
    previous = {r["product_id"]: r["price_check"] for r in rows if r["price_check"] != "www"}
    return [
        {"producer": b.producer, "label": b.label, "price_grosze": final[b.product_id][0], "in_stock": b.in_stock, "url": b.url}
        for b in bars
        if final[b.product_id][1] == HIT and previous.get(str(b.product_id)) != HIT
    ]


def save(bars, final, spot, today: str, fetched_at: str, force: bool) -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    prices = read_csv(PRICES_CSV)
    previous_dates = sorted({r["date"] for r in prices})
    previous_count = sum(1 for r in prices if previous_dates and r["date"] == previous_dates[-1])
    validate(bars, final, previous_count)

    # Cena standardowa z www ma pierwszeństwo; hit zapisujemy obok niej.
    prices = [r for r in prices if r["date"] != today or r["price_check"] == "www"]
    from_www = {r["product_id"] for r in prices if r["date"] == today}
    for bar in sorted(bars, key=lambda b: (b.metal, b.weight_g, b.product_id)):
        price, check = final[bar.product_id]
        if str(bar.product_id) in from_www and check != HIT:
            continue
        prices.append(
            {
                "date": today,
                "fetched_at_utc": fetched_at,
                "product_id": bar.product_id,
                "sku": bar.sku,
                "price_grosze": price,
                "in_stock": 1 if bar.in_stock else 0,
                "price_check": check,
            }
        )
    prices.sort(key=lambda r: r["date"])  # sortowanie stabilne: kolejność w obrębie dnia zostaje
    write_csv(PRICES_CSV, PRICES_HEADER, prices)

    if spot:
        spot_rows = [r for r in read_csv(SPOT_CSV) if r["date"] != today]
        spot_rows.append(
            {
                "date": today,
                "fetched_at_utc": fetched_at,
                "gold_usd_oz": spot.get("gold", {}).get("usd_oz", ""),
                "silver_usd_oz": spot.get("silver", {}).get("usd_oz", ""),
                "usd_pln": (spot.get("gold") or spot.get("silver") or {}).get("usd_pln", ""),
                "quote_time": (spot.get("gold") or spot.get("silver") or {}).get("quote_time", ""),
            }
        )
        spot_rows.sort(key=lambda r: r["date"])
        write_csv(SPOT_CSV, SPOT_HEADER, spot_rows)

    products = json.loads(PRODUCTS_JSON.read_text(encoding="utf-8")) if PRODUCTS_JSON.exists() else {}
    for bar in bars:
        key = str(bar.product_id)
        entry = products.get(key, {"first_seen": today})
        entry.update(
            {
                "id": bar.product_id,
                "sku": bar.sku,
                "metal": bar.metal,
                "producer": bar.producer,
                "name": bar.name,
                "label": bar.label,
                "weight_g": bar.weight_g,
                "url": bar.url,
                "last_seen": today,
            }
        )
        products[key] = entry
    products = dict(sorted(products.items(), key=lambda kv: (kv[1]["metal"], kv[1]["weight_g"], kv[1]["id"])))
    write_json(PRODUCTS_JSON, products)


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--force", action="store_true", help="nadpisz dzisiejszy odczyt, jeśli już jest")
    ap.add_argument("--dry-run", action="store_true", help="pobierz i wypisz, bez zapisu")
    ap.add_argument("--hits-file", type=Path, help="zapisz tu nowe hity cenowe (JSON), jeśli są")
    args = ap.parse_args(argv)

    now_utc = datetime.now(timezone.utc).replace(microsecond=0)
    today = warsaw_now(now_utc).date().isoformat()
    fetched_at = now_utc.isoformat().replace("+00:00", "Z")

    if not args.force and not args.dry_run and any(r["date"] == today and r["price_check"] != "www" for r in read_csv(PRICES_CSV)):
        print(f"Odczyt z {today} już jest. Nic nie robię (użyj --force, żeby nadpisać).")
        return 0

    print(f"Odczyt {today} ({fetched_at})")
    try:
        bars, final, spot = collect()
    except ShopRefused as e:
        # Bez kodu błędu: to spodziewany wynik, a nie awaria do zgłaszania mailem co dzień.
        print(f"::notice title=Sklep nadal odmawia odczytu::{e}. Ceny zostają z www.mennica.com.pl.")
        return 0
    except FetchError as e:
        print(f"BŁĄD: {e}", file=sys.stderr)
        return 1

    for bar in sorted(bars, key=lambda b: (b.metal, b.weight_g)):
        price, check = final[bar.product_id]
        zl = f"{price // 100:,}".replace(",", " ") + f",{price % 100:02d} zł"
        print(f"  {bar.metal:6} {bar.producer:16} {bar.label:28} {zl:>15}  {'na stanie' if bar.in_stock else 'brak':9}  SKU {bar.sku}  [{check}]")
    for k, v in spot.items():
        print(f"  spot {k}: {v['usd_oz']} USD/oz, USD/PLN {v['usd_pln']}, {v['quote_time']}")

    if args.dry_run:
        return 0
    hits = new_hits(bars, final, read_csv(PRICES_CSV))
    try:
        save(bars, final, spot, today, fetched_at, args.force)
    except FetchError as e:
        print(f"BŁĄD: {e}", file=sys.stderr)
        return 1
    if hits and args.hits_file:
        write_json(args.hits_file, hits)
    print(f"Zapisano ceny ({len(bars)} szt.) do {PRICES_CSV.relative_to(ROOT)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
