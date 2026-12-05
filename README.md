# Poraba elektrike

Osebni projekt za razumevanje porabe gospodinjstva. Dnevno poročilo iz 15-minutnih odčitkov pokaže porabo, cenovno oceno, spremembo glede na isti datum lani in najvišjo 15-minutno moč. Ocena stroška je vedno označena z obsegom postavk.

## Preizkusi demo

```sh
npm run demo
npm test
```

Demo deluje z Node.js 22+ in uporablja sintetične podatke. Če manjka kateri od pričakovanih intervalov, poročilo prikaže število prejetih odčitkov. Čas se obravnava v pasu Europe/Ljubljana, vključno z dnevi, ko se ura premakne.

## Kako deluje

```mermaid
flowchart LR
    M[Moj Elektro API] --> W[Cloudflare Worker]
    W --> S[Izračun porabe in stroška]
    S --> T[Zasebna Telegram skupina]
    S --> C[Primerjava z istim datumom lani]
```

Javni naslov Workerja prikaže enako sintetično poročilo kot lokalni demo. Razporejeni zagon pripravi včerajšnji povzetek okoli 19.30 po ljubljanskem času. Odčitki Moj Elektro lahko prispejo pozneje.

## Nastavitev

1. Na Cloudflare Workers namesti glavni Worker z vstopno datoteko `worker.mjs`. Pred objavo z Wranglerjem v konfiguracijo vključi obstoječe povezave in nastavitve Workerja.
2. V **Variables and Secrets** dodaj štiri vrednosti kot **Secret**. `MOJ_ELEKTRO_METER` je EIMM merilnega mesta, `MOJ_ELEKTRO_TOKEN` je žeton s portala Moj Elektro, `TELEGRAM_TOKEN` je žeton bota, `TELEGRAM_CHAT_ID` pa identifikator zasebne skupine. Bota dodaj v skupino pred prvim zagonom.
3. Za zagon v Cloudflaru preveri Cron Triggerja `30 17 * * *` in `30 18 * * *`. Z dvema terminoma UTC in lokalnim pogojem poročilo odpošlje en dnevni termin v obeh sezonskih časih. Če urnik teče iz Home Assistanta, uporabi paket iz naslednjega razdelka in nastavi `DAILY_TRIGGER=home-assistant`.

Za dneve od marca do decembra 2026 so v oceni stroška porabe energija, omrežnina za energijo, količinsko odvisne dajatve in DDV. Za ostale datume je prikazana ocena same dobave z DDV po trenutnem rednem ceniku GEN-I. Datumi so brez fiksnih stroškov računa. Pri spremembi cenika posodobi tarifne parametre.

## Odčitek bojlerja iz Home Assistanta

1. Workerju dodaj zaseben Workers KV namespace pod imenom `BOILER_READINGS` in neodvisen naključni žeton `BOILER_INGEST_TOKEN` kot **Secret**.
2. V Home Assistantu izberi preverjen dnevni seštevek v kWh. Če vtičnica poroča moč v W, najprej izračunaj energijo s pomočnikom Integral in nato uporabi Utility Meter z dnevnim ciklom. Uporabi samo končana obdobja s popolnim zajemom.
3. Po polnoči in dovolj zgodaj pred poročilom ob 19.30 prek HTTPS pošlji `POST /api/boiler-daily` z glavo `Authorization: Bearer <žeton>` in telesom `{"day":"YYYY-MM-DD","kwh":2.4}`. Datum je včerajšnji datum po času Europe/Ljubljana. Številka v primeru je sintetična. Uspešen sprejem vrne HTTP 204. Ponovitev z istim datumom posodobi obstoječi odčitek.

Worker doda poročilu samo veljaven seštevek za isti dan. Odčitki ostanejo v KV za zgodovino na zasebnem dashboardu. Ob manjkajočem odčitku se poročilo o skupni porabi še vedno pošlje. Javni demo uporablja sintetične podatke.

## Odčitek klime iz Home Assistanta

1. V Home Assistantu poišči senzor trenutne moči vtičnice **Klima**. V `secrets.yaml` nastavi `climate_power_entity` na ID tega senzorja v W in `climate_daily_url` na isti Worker z dodano potjo `/api/climate-daily`. Uporabi obstoječi `boiler_ingest_authorization`.
2. Datoteko [poraba_klima.yaml](home-assistant/poraba_klima.yaml) dodaj poleg datoteke za bojler. V obstoječi blok `homeassistant.packages` dodaj vrstico `poraba_klima: !include poraba_klima.yaml`. Preveri konfiguracijo, ponovno zaženi Home Assistant in preveri entiteti `sensor.klima_energija` in `sensor.klima_dnevna_poraba`.
3. Objavi `worker.mjs` in `dashboard.mjs` v obstoječa Cloudflare Workerja. HA pošlje prvi popolni dnevni seštevek naslednje jutro ob 07.30. Isti seštevek se pojavi na dashboardu in v Telegram poročilu.

## Telegram na zahtevo

V produkcijskem Workerju nastavi `TELEGRAM_WEBHOOK_URL` na njegov HTTPS naslov z dodano potjo `/api/telegram`. Na istem naslovu kliči `POST /api/telegram-setup` z glavo `Authorization: Bearer <BOILER_INGEST_TOKEN>` za aktivacijo webhooka. HTTP 204 potrdi nastavitev. HTTP 409 pomeni, da bot že uporablja drug webhook. Bot v obstoječi skupini sprejme ukaz `/poraba` in odgovori s svežim poročilom za včeraj.

### Večerni zagon iz Home Assistanta

Paket `home-assistant/poraba_bojler.yaml` poleg merjenja vključuje overjen klic ob 19.30 po času Europe/Ljubljana. V `secrets.yaml` nastavi `poraba_daily_trigger_url` in `poraba_telegram_setup_url` na produkcijski Worker z dodanima potema `/api/daily-trigger` in `/api/telegram-setup`. Po ponovnem nalaganju YAML lahko akcijo `rest_command.poraba_setup_telegram` ročno izvede skrbnik. Pri nastavitvi `DAILY_TRIGGER=home-assistant` Worker sprejme večerni klic samo ob 19.30, njegov Cron Trigger pa preskoči pošiljanje. Odčitki na dashboardu in ukaz v Telegramu delujejo z že zbranimi podatki tudi med izpadom Home Assistanta.

## Zasebni dashboard

Za samodejno osveževanje dashboard Workerju dodaj zasebno povezavo Service Binding z imenom `DAILY_READINGS` in ciljem `poraba-elektrike`. V oba Workerja shrani isti naključni žeton `DASHBOARD_REFRESH_TOKEN` kot produkcijski Secret. Žeton dovoljuje le branje včerajšnjega seštevka. Ob prijavljenem obisku dashboard sam pridobi manjkajoč včerajšnji seštevek. Odprti pogled za včeraj se osveži vsakih 15 minut. Če vir še zbira odčitke, prikaže število objavljenih intervalov. Pošiljanje večernega poročila poteka ločeno.

Namesti `dashboard.mjs` kot ločen Worker in poveži isti Workers KV kot `BOILER_READINGS`. V tem Workerju kot produkcijski Secret nastavi `DASHBOARD_PASSWORD` z dolgim naključnim geslom. Dashboard po prijavi izda podpisan sedemdnevni piškotek. Podatki brez prijave niso dostopni, odgovori pa se ne predpomnijo. Poročila v Telegramu shranijo popolne dnevne seštevke v isti KV. Na grafu so manjkajoči dnevi označeni. Zgodovina se dopolnjuje s prvimi odčitki po namestitvi.

## Viri

- [Navodila Moj Elektro in API](https://mojelektro.si/navodila)
- [GEN-I redni cenik](https://gen-i.si/dom/elektricna-energija/ceniki-in-akcije/redni-cenik-elektricne-energije-za-gospodinjske-odjemalce/)
- [URO – omrežnina](https://www.uro.si/prenova-omre%C5%BEnine/tarifne-postavke)
- [Cloudflare Cron Triggers](https://developers.cloudflare.com/workers/configuration/cron-triggers/)
