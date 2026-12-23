# Plan: historia cen sztabek Mennicy Polskiej

Rozeznanie zrobione 6.12.2026 (niedziela). Aplikacja jeszcze nie istnieje, to jest plan jej budowy.

## Decyzje

| Sprawa | Wybór |
|---|---|
| Gdzie działa zbieranie | GitHub Actions (chmura), wykresy na GitHub Pages |
| Jak często | raz dziennie |
| Co śledzimy | pojedyncze sztabki złota i srebra wszystkich producentów (bez zestawów); strona pokazuje najtańszą dostępną w każdej gramaturze, bez odlewanych (zmiana z 23.12.2026, wcześniej tylko Mennica Polska) |

## Co ustaliłem na stronie

**Źródło cen.** Sklep stoi na WordPressie z WooCommerce i ma publiczne API (WooCommerce Store API), które działa bez logowania:

- `https://inwestycje.mennica.com.pl/wp-json/wc/store/v1/products?category=160&per_page=100` to kategoria „Sztabki złota” (45 pozycji),
- `...?category=170&per_page=100` to „Sztabki srebra” (12 pozycji).

Cena przychodzi w groszach jako liczba całkowita, np. `"price": "1703500"` przy `currency_minor_unit: 2`, czyli 17 035,00 zł. Nic nie trzeba zaokrąglać, więc zapisana kwota będzie co do grosza ta sama co na stronie.

**Zgodność z tym, co widać.** Porównałem trzy miejsca: listę kategorii w przeglądarce, stronę produktu i API. Kwoty się zgadzają (1 g złota 680,00 zł, 1 oz 17 035,00 zł, srebro 100 g 1 045,00 zł). Strona produktu ma cenę w zwykłym HTML (`<p class="price">` z `woocommerce-Price-amount`), więc skrypt może ją odczytać bez przeglądarki i użyć do kontroli. Lista kategorii dociąga produkty JavaScriptem (`admin-ajax.php`), dlatego jej nie parsujemy.

**Dostęp spoza przeglądarki.** Zwykłe zapytanie z PowerShella dostaje odpowiedź 200 przez Cloudflare z nagłówkiem `CF-Cache-Status: DYNAMIC`, czyli świeże dane, a nie kopię z cache. `robots.txt` nie blokuje `/wp-json/`. Nie wiem jeszcze, czy Cloudflare tak samo przepuści serwery GitHuba (patrz Ryzyka).

**Nazwa nie wystarczy do rozpoznania produktu.** Są pary o identycznej nazwie i różnych SKU. Srebro 250 g kosztuje 2 560,00 zł (SKU 8119509, na stanie) albo 1 980,00 zł (SKU 5509065, brak). Podobnie jest ze złotem 10 g, 100 g odlewaną i 250 g odlewaną. Każdą sztabkę śledzimy po ID produktu i SKU, a w aplikacji pokazujemy SKU i dostępność.

**Produkty niedostępne.** Strona domyślnie filtruje listę do dostępnych (`?_filter=dostepne`), ale niedostępne sztabki nadal mają swoją stronę z ceną. Zapisujemy je też, z flagą dostępności.

**Notowania kruszcu.** Strony „Odkup złota” i „Odkup srebra” mają w HTML notowanie w USD za uncję i kurs USD/PLN (`data-goldprice`, `data-actualUSD`). Dziś: złoto 3 786,82 USD, srebro 46,23 USD, USD/PLN 4,1093, „kurs z dnia 2026-12-04 23:57:30”. Z tego da się policzyć, ile Mennica dolicza ponad wartość samego metalu. Dla 1 oz złota wychodzi ok. 9,5%, dla 1000 g srebra ok. 32% (w tym 23% VAT, którym srebro w Polsce jest obłożone, a złoto inwestycyjne nie). Zbieramy to od pierwszego dnia, bo historii tych notowań w tej formie później nie odtworzymy.

**Częstotliwość zmian cen.** Mennica nigdzie nie podaje, jak często zmienia cennik. Notowanie na stronie odkupu ma datę z piątku wieczorem, więc w weekendy ceny raczej stoją.

## Śledzone sztabki (stan 6.12.2026)

Reguła wyboru: nazwa zaczyna się od „Sztabka Złota – Mennica Polska –” albo „Sztabka Srebra – Mennica Polska –”. Zestawy i inni producenci odpadają, a nowa sztabka Mennicy pojawi się w danych sama.

| Metal | Gramatura | ID | SKU | Cena | Dostępność |
|---|---|---|---|---:|---|
| złoto | 0,25 g | 18956 | 8118446 | 180,00 zł | na stanie |
| złoto | 0,5 g | 18955 | 8118447 | 355,00 zł | na stanie |
| złoto | 1 g | 3780 | 8111545 | 680,00 zł | na stanie |
| złoto | 2 g | 142977 | 8111546 | 1 225,00 zł | na stanie |
| złoto | 5 g | 3807 | 8110441 | 2 825,00 zł | na stanie |
| złoto | 10 g | 4395 | 8110442 | 5 605,00 zł | na stanie |
| złoto | 10 g | 7737 | 5508151 | 5 605,00 zł | brak |
| złoto | 20 g | 3753 | 8110443 | 11 055,00 zł | na stanie |
| złoto | 1 oz | 3972 | 8110444 | 17 035,00 zł | na stanie |
| złoto | 50 g | 3754 | 8110445 | 27 015,00 zł | na stanie |
| złoto | 100 g | 40775 | 8110446 | 51 530,00 zł | na stanie |
| złoto | 100 g odlewana | 152022 | 8118582 | 54 030,00 zł | brak |
| złoto | 100 g odlewana | 7739 | 5505135 | 51 330,00 zł | brak |
| złoto | 250 g odlewana | 7589 | 5505136 | 128 140,00 zł | na stanie |
| złoto | 250 g odlewana | 20217 | 8118583 | 134 455,00 zł | brak |
| złoto | 500 g odlewana | 20216 | 8118581 | 267 660,00 zł | brak |
| złoto | 1000 g | 20215 | 8118585 | 535 320,00 zł | brak |
| srebro | 100 g | 65295 | 8119508 | 1 045,00 zł | na stanie |
| srebro | 250 g | 65288 | 8119509 | 2 560,00 zł | na stanie |
| srebro | 250 g | 128162 | 5509065 | 1 980,00 zł | brak |
| srebro | 10 oz | 25903 | 8118647 | 3 140,00 zł | na stanie |
| srebro | 500 g | 65287 | 8119510 | 5 005,00 zł | na stanie |
| srebro | 1000 g nienumerowana | 95311 | 8119957 | 8 075,00 zł | na stanie |

Razem 23 pozycje: 17 złotych i 6 srebrnych.

## Architektura

```
GitHub Actions (raz dziennie)
   └─ skrypt Python ──> API sklepu + strony produktów + strony odkupu
         └─ dopisuje wiersze do docs/data/*.csv i robi commit do repozytorium
               └─ GitHub Pages serwuje katalog docs/
                     └─ dashboard w przeglądarce (komputer, telefon)
```

Struktura projektu:

```
mennica/
  scraper/fetch_prices.py        skrypt zbierający
  scraper/tests/                 testy na zapisanych odpowiedziach z dziś
  docs/index.html, app.js, style.css   dashboard
  docs/data/prices.csv           ceny dzienne
  docs/data/products.json        opis sztabek
  docs/data/spot.csv             notowania kruszcu i USD/PLN
  .github/workflows/daily.yml    harmonogram
  README.md
```

Format danych:

- `prices.csv`: `date, fetched_at_utc, product_id, sku, price_grosze, in_stock`
- `products.json`: dla każdego ID nazwa, metal, masa w gramach, SKU, link, data pierwszego i ostatniego odczytu
- `spot.csv`: `date, fetched_at_utc, gold_usd_oz, silver_usd_oz, usd_pln, quote_time`

CSV, bo da się go otworzyć w Excelu, a GitHub pokazuje przy każdym commicie, co się zmieniło. 23 wiersze dziennie to ok. 8 400 rocznie, czyli kilkaset KB.

## Skrypt zbierający

Python, tylko biblioteka standardowa, żeby nie było czego instalować ani aktualizować.

1. Pobiera API dla kategorii 160 i 170 (ze stronicowaniem) i wybiera sztabki według reguły z tabeli.
2. Dla każdej sztabki otwiera stronę produktu i odczytuje cenę z HTML. Jeśli różni się od ceny z API, zapisuje cenę ze strony produktu (tę widzi klient) i zgłasza rozbieżność w logu.
3. Odczytuje notowania z „Odkup złota” i „Odkup srebra”.
4. Dopisuje wiersze z dzisiejszą datą. Jeśli dzisiejsze dane już są, nic nie dubluje, więc ponowne uruchomienie jest bezpieczne.
5. Sprawdza wynik: każda cena większa od zera, kwota w oczekiwanym formacie, liczba sztabek nie spadła nagle o połowę. Gdy coś się nie zgadza, kończy się błędem i niczego nie zapisuje. GitHub wysyła wtedy maila o nieudanym przebiegu.

Ruch to ok. 27 zapytań dziennie z pauzą między nimi i User-Agentem, który mówi, że to prywatny skrypt do śledzenia cen.

Testy działają na odpowiedziach API i HTML zapisanych dzisiaj, więc wykryją, czy parser nadal rozumie format.

## Harmonogram na GitHub Actions

- Crony `7 8` i `7 9` w UTC, czyli 10:07 w Polsce i latem, i zimą; przebieg wypadający przed 10:00 czasu polskiego jest pomijany. Pierwotnie było `0 10`, ale 2026-12-07 GitHub pominął start o pełnej godzinie. GitHub potrafi spóźnić start o kilka do kilkudziesięciu minut. Godzinę zmienia się jedną linijką.
- Zapasowe crony `37 9`, `23 11` i `13 14`, które robią cokolwiek tylko wtedy, gdy poranny przebieg nie zapisał danych z tego dnia. Nadal powstaje jeden odczyt dziennie.
- Przycisk „Run workflow” do ręcznego uruchomienia.
- Trzy próby z przerwą, zanim przebieg uzna się za nieudany.
- Dane trafiają do repozytorium jako commit od `github-actions[bot]`.
- W publicznym repozytorium GitHub wyłącza harmonogram po 60 dniach bez aktywności. Codzienny commit z danymi powinien to wykluczyć, a gdyby jednak się zdarzyło, przychodzi mail i harmonogram włącza się jednym kliknięciem.

## Dashboard (GitHub Pages)

Jedna strona bez serwera i bez kompilacji: HTML, JavaScript i biblioteka wykresów Apache ECharts. Czyta pliki CSV z repozytorium.

1. **Kafelki na górze:** aktualna cena wybranej sztabki złota i srebra, zmiana od wczoraj, z tygodnia, z miesiąca i od początku zbierania, najniższa i najwyższa cena w historii.
2. **Główny wykres:** przełącznik złoto/srebro, wybór sztabek, zakres (7 dni, 30 dni, 90 dni, rok, całość), przybliżanie myszką i palcem. Trzy tryby osi: cena w zł, cena za gram, zmiana w % od pierwszego dnia. Ostatni tryb pozwala porównać sztabkę 1 g z 1 oz na jednym wykresie.
3. **Tabela sztabek:** cena, cena za gram, zmiana dzienna, dostępność, SKU, link do produktu w sklepie, sortowanie po kolumnach.
4. **Cena za gram a gramatura:** wykres słupkowy, który pokazuje, ile kosztuje kupowanie w małych sztabkach. Dziś 1 g złota wychodzi 680,00 zł za gram, a sztabka 100 g 515,30 zł za gram.
5. **Narzut ponad wartość kruszcu:** wykres w procentach liczony z notowań ze strony odkupu, z widoczną datą notowania.
6. **Dostępność w czasie:** pasek pokazujący, kiedy dana sztabka była na stanie.
7. **Pobierz dane:** przycisk do ściągnięcia CSV.

Kwoty liczone są na groszach (liczbach całkowitych) i formatowane dopiero przy wyświetlaniu, w zapisie jak na stronie Mennicy (17 035,00 zł). Strona po polsku, z jasnym i ciemnym motywem, działa na telefonie.

Przez pierwsze dni wykres będzie miał kilka punktów. Do sprawdzenia wyglądu mogę zrobić osobny podgląd na danych testowych, ale te dane nigdy nie trafią do prawdziwych plików.

## Etapy prac

**Etap 0. Przygotowanie.**
Twoja część: konto na GitHubie (jeśli go nie ma) i zalogowanie w przeglądarce, gdy o to poproszę. Hasło wpisujesz wyłącznie Ty.
Moja część: instalacja Git i GitHub CLI przez `winget` (teraz żadnego z nich nie ma na komputerze), założenie publicznego repozytorium. Darmowe GitHub Pages wymaga repozytorium publicznego. Widoczne będą tylko ceny Mennicy i kod, żadnych Twoich danych.
Pierwszy odczyt cen zapisuję od razu na starcie, jeszcze przed resztą prac, bo każdy dzień zwłoki to brakujący punkt na wykresie.

**Etap 1. Skrypt zbierający i testy**, uruchomiony lokalnie. Efekt: pierwsze prawdziwe wiersze w `prices.csv` i `spot.csv`.

**Etap 2. Automatyzacja na GitHub Actions.** Workflow, sprawdzenie, czy Cloudflare przepuszcza serwery GitHuba, ponowienia, mail przy błędzie. Efekt: dane dopisują się same codziennie.

**Etap 3. Dashboard na GitHub Pages.** Efekt: stały link do wykresów, działający też na telefonie.

**Etap 4 (opcjonalny).** Powiadomienie o zmianie ceny o więcej niż X% (mail albo Telegram), stosunek ceny złota do srebra, instalacja dashboardu na telefonie jak aplikacji (PWA).

## Ryzyka i plan B

- **Cloudflare blokuje serwery GitHuba.** To najbardziej prawdopodobny problem, bo z domowego łącza wszystko działa. Plan B: ten sam skrypt uruchamiany z Harmonogramu zadań Windows na tym komputerze, który wysyła dane do repozytorium przez git. Dashboard zostaje na GitHub Pages. Minus: dziura w danych w dni, gdy komputer jest wyłączony.
- **Mennica przebuduje sklep albo wyłączy API.** Walidacja zatrzyma zapis, przyjdzie mail, poprawiam parser. Cena ze strony produktu daje drugie, niezależne źródło.
- **Nowy SKU zamiast starego** (np. nowe opakowanie). Na wykresie pojawi się nowa linia. W aplikacji dodam możliwość połączenia ich w jedną serię.
- **Pominięty dzień** przez awarię GitHuba albo sklepu. Na wykresie widać przerwę. Brakujących wartości nie zgadujemy.
- **Regulamin sklepu.** `robots.txt` nie blokuje API, ruch jest znikomy, dane służą do prywatnego użytku. Regulaminu sklepu pod tym kątem nie czytałem.

## Otwarte sprawy (nie blokują startu)

- Godzina odczytu. Proponuję 11:00 zimą / 12:00 latem.
- Czy masz już konto na GitHubie.
- Czy chcesz powiadomień z Etapu 4 i przez jaki kanał.
