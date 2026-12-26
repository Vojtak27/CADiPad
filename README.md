# CADiPad

Prohlížeč výkresů DWG a DXF pro iPad, včetně negrafických (BIM) vlastností z BricsCADu.

- Výkres se zpracuje přímo v zařízení. Aplikace nemá server, měření návštěvnosti ani cizí skripty.
- Původní soubor nepřepisuje. Úpravy ukládá do nové kopie DWG, kterou před vydáním znovu načte a zkontroluje. Poznámky ukládá zvlášť a umí je předat jako DXF.
- Umí listy s tiskovými styly, měření, hledání textů, polohu v S-JTSK a obarvení podle BIM vlastností.
- Vlastní písma SHX a TTF si uživatel nahraje v aplikaci. Zůstávají v jeho zařízení a do repozitáře nepatří.

## Složení

- `core/` – jádro v Rustu (WebAssembly): čtení DWG, geometrie, písma, BIM vlastnosti
- `web/` – ovládání a kreslení ve WebGL2
- `.github/workflows/web.yml` – sestavení a zveřejnění na GitHub Pages

## Sestavení

`core/prepare.sh` stáhne a upraví knihovnu, zbytek je v `.github/workflows/web.yml`.

## Použité části

- [acadrust](https://github.com/hakanaktt/acadrust), MPL 2.0, s úpravami v `core/patches/`
- písma Liberation, SIL Open Font License 1.1 (`core/fonts/OFL.txt`)
