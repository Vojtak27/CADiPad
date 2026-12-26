# CADiPad

Prohlížeč výkresů DWG a DXF pro iPad, včetně negrafických (BIM) vlastností z BricsCADu.

- Výkres se zpracuje přímo v zařízení. Aplikace nemá server, měření návštěvnosti ani cizí skripty.
- Výkresy jen čte, nic v nich nemění.
- Vlastní písma SHX a TTF si uživatel nahraje v aplikaci. Zůstávají v jeho zařízení a do repozitáře nepatří.

## Složení

- `core/` – jádro v Rustu (WebAssembly): čtení DWG, geometrie, písma, BIM vlastnosti
- `web/` – ovládání a kreslení ve WebGL2
- `.github/workflows/web.yml` – sestavení a zveřejnění na GitHub Pages

## Použité části

- [acadrust](https://github.com/hakanaktt/acadrust), MPL 2.0
- písma Liberation, SIL Open Font License 1.1 (`core/fonts/OFL.txt`)
