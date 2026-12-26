# Ceny sztabek Mennicy Polskiej

Codzienny zapis cen sztabek złota i srebra (wszystkich producentów) ze sklepu
[inwestycje.mennica.com.pl](https://inwestycje.mennica.com.pl/) i strona z wykresami:
**https://siemasz222.github.io/mennica-ceny/**

- `scraper/fetch_prices.py` pobiera ceny (API sklepu, sprawdzone ceną ze strony produktu) i notowania kruszcu ze stron odkupu.
- `scraper/fetch_www.py` pobiera standardowe ceny jedenastu sztabek złota z firmowej strony www.mennica.com.pl (`price_check` = `www`). Uruchamia go `.github/workflows/www.yml` cztery razy dziennie; zostaje najnowsza cena z dnia, z godziną odczytu.
- `docs/data/` to zebrane dane: `prices.csv` (ceny w groszach), `spot.csv` (USD/oz i USD/PLN), `products.json` (opis sztabek).
- Strona pokazuje dla każdej gramatury najtańszą dostępną sztabkę, bez względu na producenta. Odlewane są zapisywane w danych, ale na stronie pomijane.
- `docs/` to dashboard publikowany przez GitHub Pages. `?demo=1` pokazuje go na losowych danych testowych.
- `docs/manifest.webmanifest` i `docs/icons/` pozwalają zainstalować stronę jak aplikację. Wersja z zaokrąglonym tłem (`icon.svg`) idzie na pulpit komputera, z pełnym tłem (`icon-tlo.svg`) na telefon.
- `.github/workflows/daily.yml` raz dziennie (10:37 zimą, 11:37 latem) sprawdza zwykłym, podpisanym zapytaniem, czy sklep wpuszcza odczyt. Gdy odmawia, kończy się bez błędu. Gdy wpuści, dopisuje ceny, których nie ma na www, a hity cenowe zapisuje z `price_check` = `hit`. Aplikacja pokazuje je tylko w pasku „Sprawdź hity cenowe” na górze.

## Lokalnie

```powershell
py scraper/fetch_prices.py --dry-run          # pobierz i pokaż, bez zapisu
py scraper/fetch_prices.py                    # zapisz dzisiejszy odczyt
py -m unittest discover -s scraper/tests -v   # testy
py -m http.server 8765 --directory docs       # dashboard pod http://localhost:8765
```

Plan i ustalenia z rozeznania: [PLAN.md](PLAN.md).
