"""Testy odczytu z www.mennica.com.pl na fragmentach stron zapisanych 23.12.2026."""

import json
import sys
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))

import fetch_prices as fp  # noqa: E402
import fetch_www as fw  # noqa: E402

PAGE = (HERE / "fixtures" / "www_1oz.html").read_text(encoding="utf-8")
SPOT = (HERE / "fixtures" / "www_spot.html").read_text(encoding="utf-8")


class ParseTest(unittest.TestCase):
    def test_price_and_stock(self):
        self.assertEqual(fw.parse_product(PAGE, "8110444", "1 oz"), (1640000, True))
        page = PAGE.replace("W sprzedaży", "Chwilowo niedostępne")
        self.assertEqual(fw.parse_product(page, "8110444", "1 oz"), (1640000, False))

    def test_rejects_wrong_page(self):
        for args in (("8110445", "1 oz"), ("8110444", "50 g")):
            with self.assertRaises(fp.FetchError):
                fw.parse_product(PAGE, *args)
        with self.assertRaises(fp.FetchError):
            fw.parse_product(PAGE.replace('itemprop="price"', ""), "8110444", "1 oz")

    def test_spot(self):
        self.assertEqual(fw.parse_spot(SPOT), {
            "gold_usd_oz": "3605.22", "usd_pln": "4.1549", "quote_time": "2026-12-23 12:28:00"})


class SaveTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        for name, file in (("PRICES_CSV", "prices.csv"), ("SPOT_CSV", "spot.csv"), ("PRODUCTS_JSON", "products.json")):
            self.addCleanup(setattr, fp, name, getattr(fp, name))
            setattr(fp, name, Path(tmp.name) / file)
        fp.write_json(fp.PRODUCTS_JSON, {p[0]: {"last_seen": "2026-12-22"} for p in fw.PAGES.values()})
        self.spot = fw.parse_spot(SPOT)

    def reading(self, price, at):
        return {"8110444": fw.Reading(price, True, at)}

    def test_later_reading_replaces_same_day_and_keeps_history(self):
        fw.save(self.reading(1630000, "t0"), None, "2026-12-22")
        fw.save(self.reading(1640000, "t1"), self.spot, "2026-12-23")
        fw.save(self.reading(1641000, "t2"), self.spot, "2026-12-23")
        rows = [(r["date"], r["price_grosze"], r["fetched_at_utc"], r["price_check"]) for r in fp.read_csv(fp.PRICES_CSV)]
        self.assertEqual(rows, [("2026-12-22", "1630000", "t0", "www"), ("2026-12-23", "1641000", "t2", "www")])
        self.assertEqual(len(fp.read_csv(fp.SPOT_CSV)), 1)
        self.assertEqual(json.loads(fp.PRODUCTS_JSON.read_text())["3972"], {
            "last_seen": "2026-12-23", "www_url": fw.PRODUCT_URL + "sztabka-zlota-mennica-polska-1oz"})

    def row(self, product_id, check, price="1"):
        return dict.fromkeys(fp.PRICES_HEADER, "") | {
            "date": "2026-12-23", "product_id": product_id, "price_check": check, "price_grosze": price}

    def test_standard_price_replaces_shop_but_keeps_hit_and_other_bars(self):
        fp.write_csv(fp.PRICES_CSV, fp.PRICES_HEADER, [self.row("3972", "ok"), self.row("3972", "hit"), self.row("132129", "ok")])
        fw.save(self.reading(1640000, "t1"), self.spot, "2026-12-23")
        got = sorted((r["product_id"], r["price_check"]) for r in fp.read_csv(fp.PRICES_CSV))
        self.assertEqual(got, [("132129", "ok"), ("3972", "hit"), ("3972", "www")])

    def test_keeps_silver_quote_from_shop(self):
        fp.write_csv(fp.SPOT_CSV, fp.SPOT_HEADER, [dict.fromkeys(fp.SPOT_HEADER, "") | {"date": "2026-12-23", "silver_usd_oz": "41.37"}])
        fw.save(self.reading(1640000, "t1"), self.spot, "2026-12-23")
        self.assertEqual(fp.read_csv(fp.SPOT_CSV)[0]["silver_usd_oz"], "41.37")


if __name__ == "__main__":
    unittest.main()
