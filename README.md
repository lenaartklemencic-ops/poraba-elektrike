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

Javni naslov Workerja prikaže enako sintetično poročilo kot lokalni demo. Razporejeni zagon pripravi včerajšnji povzetek okoli 10.00 po ljubljanskem času. Odčitki Moj Elektro lahko prispejo pozneje.

## Nastavitev

1. Na Cloudflare Workers namesti `worker.mjs` iz konfiguracije `wrangler.jsonc` z `npx wrangler deploy`.
2. V **Variables and Secrets** dodaj štiri vrednosti kot **Secret**. `MOJ_ELEKTRO_METER` je EIMM merilnega mesta, `MOJ_ELEKTRO_TOKEN` je žeton s portala Moj Elektro, `TELEGRAM_TOKEN` je žeton bota, `TELEGRAM_CHAT_ID` pa identifikator zasebne skupine. Bota dodaj v skupino pred prvim zagonom.
3. V Cloudflare preveri Cron Trigger `0 8,9 * * *`. Z dvema urama UTC in lokalnim pogojem poročilo odpošlje en dnevni termin v obeh sezonskih časih.

Za dneve od marca do decembra 2026 so v oceni stroška porabe energija, omrežnina za energijo, količinsko odvisne dajatve in DDV. Za ostale datume je prikazana ocena same dobave z DDV po trenutnem rednem ceniku GEN-I. Datumi so brez fiksnih stroškov računa. Pri spremembi cenika posodobi tarifne parametre.

Naslednji korak projekta je dodajanje preverjenih meritev klime, bojlerja in pralnega stroja.

## Viri

- [Navodila Moj Elektro in API](https://mojelektro.si/navodila)
- [GEN-I redni cenik](https://gen-i.si/dom/elektricna-energija/ceniki-in-akcije/redni-cenik-elektricne-energije-za-gospodinjske-odjemalce/)
- [URO – omrežnina](https://www.uro.si/prenova-omre%C5%BEnine/tarifne-postavke)
- [Cloudflare Cron Triggers](https://developers.cloudflare.com/workers/configuration/cron-triggers/)
