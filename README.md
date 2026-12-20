# Vozni trezor (PWA)

Privatni, lokalni i enkriptirani web dnevnik potrošnje goriva, ruta i troškova održavanja vozila (pranje, tekućine, servis, parking).

## Privatnost i sigurnost
- **Nema servera, baze ni analitike.** Sav kod u repozitoriju je potpuno općenit i ne sadrži podatke o vozilu, gradu, adresama ni rutama.
- Svi podaci spremaju se isključivo u pregledniku i enkriptirani su pomoću **PBKDF2-SHA256 (310.000 iteracija) + AES-GCM-256** (Web Crypto API).
- Šifra se nigdje ne pohranjuje u čistom tekstu — bez nje podaci u pregledniku i sigurnosna kopija nisu čitljivi.
- Opcionalni prekidač **Samo lokalna karta (0 vanjskih upita)** potpuno isključuje i učitavanje vanjskih karata.

## Objava na GitHub Pages
1. Kreiraj repozitorij na GitHubu i prebaci sadržaj ove mape.
2. Otvori **Settings → Pages → Deploy from a branch** (`main`, `/ (root)`).
3. Otvori objavljenu adresu na mobitelu ili računalu, postavi šifru i u **Postavkama** uvezi svoj lokalni profil vozila/ruta (ili unesi podatke ručno).
4. Na mobitelu instaliraj aplikaciju putem gumba **Instaliraj** (Android Chrome) ili **Dijeli → Dodaj na početni zaslon** (iPhone Safari) — otvara se bez adresne trake i radi offline.
