"""Testy parsera na odpowiedziach sklepu zapisanych 6.12.2026.

Uruchomienie z katalogu projektu:
    python -m unittest discover -s scraper/tests -v
"""

import csv
import json
import sys
import tempfile
import unittest
import urllib.error
from datetime import datetime, timezone
from pathlib import Path
from unittest import mock

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))

import fetch_prices as fp  # noqa: E402
import notify_hits  # noqa: E402

FIX = HERE / "fixtures"


def load_json(name):
    return json.loads((FIX / name).read_text(encoding="utf-8"))


def load_html(name):
    return (FIX / name).read_text(encoding="utf-8")


class SelectBarsTest(unittest.TestCase):
    def setUp(self):
        self.gold = fp.select_bars(load_json("api_cat160.json"), "zloto")
        self.silver = fp.select_bars(load_json("api_cat170.json"), "srebro")

    def test_counts(self):
        self.assertEqual(len(self.gold), 34)
        self.assertEqual(len(self.silver), 12)
        self.assertEqual(sum(b.producer == "Mennica Polska" for b in self.gold), 17)
        self.assertEqual(sum(b.producer == "Mennica Polska" for b in self.silver), 6)

    def test_excludes_sets_and_keeps_all_producers(self):
        bars = self.gold + self.silver
        self.assertFalse(any("Zestaw" in b.name for b in bars))
        self.assertEqual({b.producer for b in bars}, {"Mennica Polska", "Heraeus", "Argor Heraeus", "Umicore", "KGHM"})

    def test_ounce_in_grams_has_same_weight_as_oz(self):
        ounces = [b for b in self.gold if b.weight_g == 31.1035]
        self.assertEqual({b.product_id for b in ounces}, {3972, 70221, 132129, 7510})

    def test_skips_multipacks_and_names_without_weight(self):
        base = load_json("api_cat160.json")[0]
        names = ["Sztabka Złota – Valcambi – 10 x 1 g", "Sztabka Złota – Heraeus – Kinebar"]
        self.assertEqual(fp.select_bars([dict(base, name=n) for n in names], "zloto"), [])

    def test_one_oz(self):
        bar = next(b for b in self.gold if b.product_id == 3972)
        self.assertEqual(bar.api_price_grosze, 1703500)
        self.assertEqual(bar.label, "1 oz")
        self.assertAlmostEqual(bar.weight_g, 31.1035, places=4)
        self.assertEqual(bar.sku, "8110444")
        self.assertTrue(bar.in_stock)
        self.assertEqual(bar.url, "https://inwestycje.mennica.com.pl/sztabka-zlota-mennica-polska-1-oz/")

    def test_same_name_different_sku(self):
        bars = [b for b in self.silver if b.label == "250 g" and b.producer == "Mennica Polska"]
        self.assertEqual({(b.sku, b.api_price_grosze, b.in_stock) for b in bars},
                         {("8119509", 256000, True), ("5509065", 198000, False)})

    def test_label_spacing_and_weights(self):
        kg = next(b for b in self.gold if b.product_id == 20215)
        self.assertEqual(kg.label, "1000 g")
        self.assertEqual(kg.weight_g, 1000)
        self.assertEqual(next(b for b in self.gold if b.product_id == 18956).weight_g, 0.25)
        self.assertAlmostEqual(next(b for b in self.silver if b.product_id == 25903).weight_g, 311.0348, places=4)


class ParsePricesTest(unittest.TestCase):
    def test_amount_to_grosze(self):
        self.assertEqual(fp.amount_to_grosze("17 035,00"), 1703500)
        self.assertEqual(fp.amount_to_grosze("535 320,00"), 53532000)
        self.assertEqual(fp.amount_to_grosze("180,00"), 18000)
        self.assertEqual(fp.amount_to_grosze("1 234,05"), 123405)

    def test_product_page_in_stock(self):
        self.assertEqual(fp.parse_product_page_price(load_html("product_3972_1oz.html")), 1703500)

    def test_product_page_out_of_stock(self):
        self.assertEqual(fp.parse_product_page_price(load_html("product_128162_oos.html")), 198000)

    def test_product_page_sale_takes_new_price(self):
        page = ('<div class="product-price" data-productIdStock="1"> <p class="price">'
                '<del><span class="woocommerce-Price-amount amount"><bdi>zł&nbsp;1 100,00</bdi></span></del>'
                '<ins><span class="woocommerce-Price-amount amount"><bdi>zł&nbsp;1 045,00</bdi></span></ins></p></div>')
        self.assertEqual(fp.parse_product_page_price(page), 104500)

    def test_product_page_without_price(self):
        self.assertIsNone(fp.parse_product_page_price("<html><body>nic</body></html>"))

    def test_spot_pages(self):
        gold = fp.parse_spot_page(load_html("odkup_zlota.html"))
        silver = fp.parse_spot_page(load_html("odkup_srebra.html"))
        self.assertEqual(gold, {"usd_oz": "3786.82", "usd_pln": "4.10925", "quote_time": "2026-12-04 23:57:30"})
        self.assertEqual(silver["usd_oz"], "46.23")


class WarsawTimeTest(unittest.TestCase):
    def test_winter_and_summer(self):
        self.assertEqual(fp.warsaw_now(datetime(2026, 12, 6, 23, 30, tzinfo=timezone.utc)).date().isoformat(), "2026-12-07")
        self.assertEqual(fp.warsaw_now(datetime(2026, 7, 1, 10, 0, tzinfo=timezone.utc)).hour, 12)
        self.assertEqual(fp.warsaw_now(datetime(2026, 1, 1, 10, 0, tzinfo=timezone.utc)).hour, 11)

    def test_dst_boundaries_2026(self):
        # 2026: czas letni od 29.03 01:00 UTC do 25.10 01:00 UTC
        self.assertEqual(fp.warsaw_now(datetime(2026, 3, 29, 0, 59, tzinfo=timezone.utc)).hour, 1)
        self.assertEqual(fp.warsaw_now(datetime(2026, 3, 29, 1, 0, tzinfo=timezone.utc)).hour, 3)
        self.assertEqual(fp.warsaw_now(datetime(2026, 10, 25, 0, 59, tzinfo=timezone.utc)).hour, 2)
        self.assertEqual(fp.warsaw_now(datetime(2026, 10, 25, 1, 0, tzinfo=timezone.utc)).hour, 2)


class SaveTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        d = Path(self.tmp.name)
        self._orig = (fp.DATA_DIR, fp.PRICES_CSV, fp.SPOT_CSV, fp.PRODUCTS_JSON)
        fp.DATA_DIR, fp.PRICES_CSV, fp.SPOT_CSV, fp.PRODUCTS_JSON = d, d / "prices.csv", d / "spot.csv", d / "products.json"
        self.bars = fp.select_bars(load_json("api_cat160.json"), "zloto") + fp.select_bars(load_json("api_cat170.json"), "srebro")
        self.final = {b.product_id: (b.api_price_grosze, "ok") for b in self.bars}
        self.spot = {"gold": {"usd_oz": "3786.82", "usd_pln": "4.10925", "quote_time": "x"},
                     "silver": {"usd_oz": "46.23", "usd_pln": "4.10925", "quote_time": "x"}}

    def tearDown(self):
        fp.DATA_DIR, fp.PRICES_CSV, fp.SPOT_CSV, fp.PRODUCTS_JSON = self._orig
        self.tmp.cleanup()

    def rows(self):
        with fp.PRICES_CSV.open(encoding="utf-8") as f:
            return list(csv.DictReader(f))

    def test_same_day_twice_does_not_duplicate(self):
        fp.save(self.bars, self.final, self.spot, "2026-12-06", "t1", force=False)
        fp.save(self.bars, self.final, self.spot, "2026-12-06", "t2", force=True)
        rows = self.rows()
        self.assertEqual(len(rows), 46)
        self.assertEqual({r["fetched_at_utc"] for r in rows}, {"t2"})

    def test_next_day_appends_and_keeps_first_seen(self):
        fp.save(self.bars, self.final, self.spot, "2026-12-06", "t1", force=False)
        fp.save(self.bars, self.final, self.spot, "2026-12-07", "t2", force=False)
        self.assertEqual(len(self.rows()), 92)
        products = json.loads(fp.PRODUCTS_JSON.read_text(encoding="utf-8"))
        self.assertEqual(products["3972"]["first_seen"], "2026-12-06")
        self.assertEqual(products["3972"]["last_seen"], "2026-12-07")
        with fp.SPOT_CSV.open(encoding="utf-8") as f:
            self.assertEqual(len(list(csv.DictReader(f))), 2)

    def test_sudden_drop_in_bar_count_is_rejected(self):
        fp.save(self.bars, self.final, self.spot, "2026-12-06", "t1", force=False)
        few = self.bars[:3]
        with self.assertRaises(fp.FetchError):
            fp.save(few, self.final, self.spot, "2026-12-07", "t2", force=False)
        self.assertEqual(len(self.rows()), 46)

    def test_zero_price_is_rejected(self):
        bad = dict(self.final)
        bad[3972] = (0, "ok")
        with self.assertRaises(fp.FetchError):
            fp.save(self.bars, bad, self.spot, "2026-12-06", "t1", force=False)
        self.assertFalse(fp.PRICES_CSV.exists())


class HitsTest(SaveTest):
    LABEL = '<span class="news">Dostępny od ręki ON-LINE</span>'

    def test_label_not_menu(self):
        page = load_html("product_3972_1oz.html")
        self.assertIn("HIT CENOWY", page)  # jest w menu
        self.assertFalse(fp.is_price_hit(page))
        self.assertTrue(fp.is_price_hit(page.replace(self.LABEL, self.LABEL + "<span>Hit cenowy</span>")))

    def test_notifies_once_and_keeps_standard_price(self):
        self.final[132129] = (1554000, "hit")
        self.final[3972] = (1600000, "hit")
        www = dict.fromkeys(fp.PRICES_HEADER, "") | {"date": "2026-12-23", "product_id": "3972", "price_check": "www"}
        fp.write_csv(fp.PRICES_CSV, fp.PRICES_HEADER, [www])
        self.assertEqual({h["price_grosze"] for h in fp.new_hits(self.bars, self.final, self.rows())}, {1554000, 1600000})
        fp.save(self.bars, self.final, self.spot, "2026-12-23", "t1", force=False)
        self.assertEqual(sorted(r["price_check"] for r in self.rows() if r["product_id"] == "3972"), ["hit", "www"])
        self.assertEqual(fp.new_hits(self.bars, self.final, self.rows()), [])

    def test_issue_text(self):
        hit = {"producer": "Argor Heraeus", "label": "31,1 g", "price_grosze": 1554000, "in_stock": True, "url": "https://x"}
        issue = notify_hits.build_issue([hit], "siemasz222")
        self.assertEqual(issue["title"], "Hit cenowy: Argor Heraeus 31,1 g za 15 540,00 zł")
        self.assertEqual(issue["assignees"], ["siemasz222"])
        self.assertIn("i 1 więcej", notify_hits.build_issue([hit, hit], "siemasz222")["title"])


class RefusalTest(unittest.TestCase):
    def refuse(self, code):
        err = urllib.error.HTTPError("https://x", code, "nie", {}, None)
        return mock.patch.object(fp.urllib.request, "urlopen", side_effect=err)

    def test_refusal_is_not_retried(self):
        with self.refuse(403) as get, self.assertRaises(fp.ShopRefused):
            fp.http_get("https://x")
        self.assertEqual(get.call_count, 1)

    def test_refusal_ends_quietly_and_saves_nothing(self):
        with self.refuse(403), mock.patch.object(fp, "save") as save:
            self.assertEqual(fp.main(["--force"]), 0)
        save.assert_not_called()

    def test_server_error_is_retried_and_reported(self):
        with self.refuse(500) as get, mock.patch.object(fp.time, "sleep"):
            self.assertEqual(fp.main(["--force"]), 1)
        self.assertEqual(get.call_count, fp.RETRIES)

    def test_refusal_on_product_page_stops_reading(self):
        products = load_json("api_cat160.json")
        with mock.patch.object(fp, "fetch_category", return_value=products), mock.patch.object(fp.time, "sleep"), \
                self.refuse(403) as get, self.assertRaises(fp.ShopRefused):
            fp.collect(log=lambda *_: None)
        self.assertEqual(get.call_count, 1)


if __name__ == "__main__":
    unittest.main()
