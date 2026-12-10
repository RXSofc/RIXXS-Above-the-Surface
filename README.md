# RIXXS — Above the Surface

Open world **darat** realistis, pasangan dari *RIXXS — Beneath the Surface* (bawah laut).
Ekosistemnya prosedural dari [webgpu-biome](https://github.com/jakobholmelund/webgpu-biome)
(Three.js WebGPU, look `real` berbasis foto): pohon, rumput, batu, dan flora ditempatkan
oleh solver tanah/kelembapan/naungan, bukan scatter acak.

## Menjalankan

Butuh browser dengan **WebGPU** (Chrome/Edge terbaru; di HP: Chrome Android yang mendukung WebGPU).

```bash
npm install
npm run dev      # dev server Vite
npm run build    # hasil statis di dist/ (base "./", siap GitHub Pages)
npm run preview  # pratinjau hasil build
npm run typecheck
```

Hosting: unggah isi `dist/` apa adanya (mis. GitHub Pages). Semua aset foto library
ikut ter-bundle di `dist/assets/`.

## Kontrol

- **WASD / panah** — jalan
- **Drag mouse / sentuh** — lihat sekitar
- **Shift** — lari
- **HP** — joystick virtual kiri bawah + drag layar buat lihat

Jelajahi dunia dan temukan 5 monolit discovery: About, Projects, Skills, Interests, Contact.

## Pilihan biome & query

Tombol di bawah layar mengganti biome (halaman reload). Bisa juga lewat URL:

- `?biome=woodlandMeadow` (default) · `danishCoastalHeath` · `montaneValley` ·
  `mediterraneanKarst` · `borealTaiga` · `palmLagoon`
- `?side=240` — ukuran plot dalam meter (120–320; lebih kecil = lebih ringan)
- `?hour=15.4` — jam matahari (6–20; default sore miring buat bayangan panjang)
- Default: satu biome Woodland besar (320 m) hutan lumut berkabut + cottage, jamur, batu lumut, batang tumbang
- `?map=combined` — 6 biome dalam satu map 3x2 (600x400 m), tombol biome = teleport
- `?quality=ultra|balanced|fast` — preset detail/LOD (default balanced; ultra berat)
- `?scale=1` — skala render; tanpa parameter = adaptif mengikuti fps
- `?cloud=0.07` — tutupan awan 0..1 (kecil = langit cerah)
- `?post=0` — matikan HDR post pipeline (AO/god rays/auto-exposure/tone mapping), render mentah
- `?day=172` — hari dalam setahun / musim (1–365)

## Kredit

- Ekosistem: **webgpu-biome** beserta webgpu-trees, webgpu-grass, webgpu-rocks,
  webgpu-flora oleh jakobholmelund — lisensi MIT.
- Renderer: **three.js** (WebGPU) — lisensi MIT.
