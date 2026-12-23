"""Pobiera ceny sztabek złota z firmowej strony Mennicy, www.mennica.com.pl.

Zapasowe źródło na czas, gdy sklep inwestycje.mennica.com.pl odrzuca odczyt.
Obejmuje tylko sztabki, których cena zgadza się tam z ceną sklepu (sprawdzone 2026-12-23
względem odczytu ze sklepu z 2026-12-22, po przeliczeniu kursem kruszcu).
Wiersze mają w prices.csv `price_check` = "www". Odczyt ze sklepu z tego samego dnia
ma pierwszeństwo: nie jest nadpisywany.

Użycie:
    python scraper/fetch_www.py            # odczyt i zapis
    python scraper/fetch_www.py --dry-run  # pobierz i pokaż, nic nie zapisuj
"""

from __future__ import annotations

import argparse
import html
import json
import re
import sys
import time
import urllib.error
import urllib.request
from dataclasses import dataclass
from datetime import datetime, timezone

import fetch_prices as fp

BASE_URL = "https://www.mennica.com.pl/produkty-inwestycyjne"
PRODUCT_URL = BASE_URL + "/produkt-inwestycyjny/"
SPOT_URL = BASE_URL + "/analiza-rynku-zlota"
USER_AGENT = "mennica-ceny/1.0 (prywatny skrypt do sledzenia cen)"
SOURCE = "www"

# Pominięte celowo: 2 g, 100 g i 1000 g mają na www inną cenę niż w sklepie,
# a srebra oraz 0,25 g i 0,5 g na www nie znaleziono.
# SKU -> (id produktu w naszych danych, strona, nazwa w tytule strony)
PAGES = {
    "8111545": ("3780", "sztabka-zlota-mennica-polska-1g", "1 g"),
    "8110441": ("3807", "sztabka-zlota-mennica-polska-5g", "5 g"),
    "8110442": ("4395", "sztabka-zlota-mennica-polska-10g", "10 g"),
    "8110443": ("3753", "sztabka-zlota-mennicy-polskiej-20-g", "20 g"),
    "8110444": ("3972", "sztabka-zlota-mennica-polska-1oz", "1 oz"),
    "8110445": ("3754", "sztabka-zlota-mennicy-polskiej-50-g", "50 g"),
    "5505135": ("7739", "sztabka-zlota-mennicy-polskiej-100-g-odlewana", "100 g (odlewana)"),
    "5505136": ("7589", "sztabka-zlota-mennicy-polskiej-250-g", "250 g (odlewana)"),
    "5505137": ("7880", "sztabka-zlota-mennicy-polskiej-500-g", "500 g (odlewana)"),
}

MONTHS = ["stycznia", "lutego", "marca", "kwietnia", "maja", "czerwca", "lipca",
          "sierpnia", "września", "października", "listopada", "grudnia"]


@dataclass
class Reading:
    price_grosze: int
    in_stock: bool
    fetched_at: str


def http_get(url: str) -> str:
    """Zwykłe zapytanie. Odmowy (4xx) nie ponawiamy: strona ma prawo nas nie wpuścić."""
    last_err: Exception | None = None
    for attempt in range(1, fp.RETRIES + 1):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
            with urllib.request.urlopen(req, timeout=fp.TIMEOUT_S) as resp:
                return resp.read().decode("utf-8")
        except urllib.error.HTTPError as e:
            if e.code < 500:
                raise fp.FetchError(f"{url}: HTTP {e.code}") from e
            last_err = e
        except (urllib.error.URLError, TimeoutError, ConnectionError) as e:
            last_err = e
        if attempt < fp.RETRIES:
            time.sleep(5 * attempt)
    raise fp.FetchError(f"Nie udało się pobrać {url}: {last_err}")


def parse_product(page: str, sku: str, label: str) -> tuple[int, bool]:
    """Cena w groszach i dostępność. Sprawdza, czy to na pewno strona tej sztabki."""
    title = re.search(r"<title>(.*?)</title>", page, re.DOTALL)
    title_text = html.unescape(title.group(1)).strip() if title else ""
    if title_text != f"Sztabka Złota - Mennica Polska - {label}":
        raise fp.FetchError(f"SKU {sku}: nieoczekiwany tytuł strony {title_text!r}")
    cart = re.search(r"cart/add/sku/(\w+)", page)
    if cart and cart.group(1) != sku:
        raise fp.FetchError(f"SKU {sku}: strona dotyczy SKU {cart.group(1)}")
    price = re.search(r'itemprop="price" content="([^"]+)"', page)
    amount = re.sub(r"\s", "", html.unescape(price.group(1))) if price else ""
    if not re.fullmatch(r"\d+,\d{2}", amount) or fp.amount_to_grosze(amount) <= 0:
        raise fp.FetchError(f"SKU {sku}: nie znaleziono ceny")
    stock = re.search(r'itemprop="availability">([^<]+)<', page)
    if not stock:
        raise fp.FetchError(f"SKU {sku}: nie znaleziono dostępności")
    return fp.amount_to_grosze(amount), stock.group(1).strip() == "W sprzedaży"


def parse_spot(page: str) -> dict:
    """Notowanie złota i USD/PLN z godziną, w formacie spot.csv."""
    m = re.search(
        r'class="day">\s*(\d+)\s*</span>\s*<span class="month">\s*(\w+)\s*</span>\s*(\d{4})</span>'
        r'<span class="time">, godzina (\d{1,2}:\d{2})</span>.*?<div>([\d.]+,\d+) USD.*?<h6>([\d,]+) USD/PLN',
        page, re.DOTALL)
    if not m or m.group(2) not in MONTHS:
        raise fp.FetchError("Nie znaleziono notowania złota")
    day, month, year, clock, usd_oz, usd_pln = m.groups()
    return {
        "gold_usd_oz": usd_oz.replace(".", "").replace(",", "."),
        "usd_pln": usd_pln.replace(",", "."),
        "quote_time": f"{year}-{MONTHS.index(month) + 1:02d}-{int(day):02d} {clock.zfill(5)}:00",
    }


def utc_stamp() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def collect(log=print) -> tuple[dict[str, Reading], dict | None]:
    readings: dict[str, Reading] = {}
    for sku, (_, slug, label) in PAGES.items():
        try:
            price, in_stock = parse_product(http_get(PRODUCT_URL + slug), sku, label)
            readings[sku] = Reading(price, in_stock, utc_stamp())
        except fp.FetchError as e:
            log(f"  ! {label}: {e}")
        time.sleep(fp.PAUSE_S)
    if len(readings) <= len(PAGES) / 2:
        raise fp.FetchError(f"Odczytano tylko {len(readings)} z {len(PAGES)} sztabek")
    try:
        spot = parse_spot(http_get(SPOT_URL))
    except fp.FetchError as e:
        log(f"  ! notowanie: {e}")
        spot = None
    return readings, spot


def save(readings: dict[str, Reading], spot: dict | None, today: str) -> int:
    """Zapisuje ceny z dzisiaj. Zwraca liczbę zapisanych sztabek (0, gdy jest już odczyt ze sklepu)."""
    rows = fp.read_csv(fp.PRICES_CSV)
    if any(r["date"] == today and r["price_check"] != SOURCE for r in rows):
        return 0
    ids = {PAGES[sku][0] for sku in readings}
    rows = [r for r in rows if not (r["date"] == today and r["product_id"] in ids)]
    for sku, reading in readings.items():
        rows.append({
            "date": today,
            "fetched_at_utc": reading.fetched_at,
            "product_id": PAGES[sku][0],
            "sku": sku,
            "price_grosze": reading.price_grosze,
            "in_stock": 1 if reading.in_stock else 0,
            "price_check": SOURCE,
        })
    rows.sort(key=lambda r: r["date"])
    fp.write_csv(fp.PRICES_CSV, fp.PRICES_HEADER, rows)

    if spot:
        spots = [r for r in fp.read_csv(fp.SPOT_CSV) if r["date"] != today]
        spots.append({"date": today, "fetched_at_utc": utc_stamp(), "silver_usd_oz": "", **spot})
        spots.sort(key=lambda r: r["date"])
        fp.write_csv(fp.SPOT_CSV, fp.SPOT_HEADER, spots)

    products = json.loads(fp.PRODUCTS_JSON.read_text(encoding="utf-8"))
    for sku in readings:
        product_id, slug, _ = PAGES[sku]
        products[product_id].update(last_seen=today, www_url=PRODUCT_URL + slug)
    fp.write_json(fp.PRODUCTS_JSON, products)
    return len(readings)


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--dry-run", action="store_true", help="pobierz i wypisz, bez zapisu")
    args = ap.parse_args(argv)
    try:
        readings, spot = collect()
    except fp.FetchError as e:
        print(f"BŁĄD: {e}", file=sys.stderr)
        return 1
    for sku, r in readings.items():
        print(f"  {PAGES[sku][2]:18} {r.price_grosze / 100:>12.2f} zł  {'na stanie' if r.in_stock else 'brak':9}  SKU {sku}  {r.fetched_at}")
    print(f"  notowanie: {spot}")
    if args.dry_run:
        return 0
    today = fp.warsaw_now(datetime.now(timezone.utc)).date().isoformat()
    n = save(readings, spot, today)
    print(f"Zapisano {n} cen." if n else "Jest już dzisiejszy odczyt ze sklepu, nic nie zmieniam.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
