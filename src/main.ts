// RIXXS — Above the Surface
// Open world darat realistis: ekosistem prosedural dari webgpu-biome (Three.js WebGPU,
// look "real" berbasis foto), dijelajahi jalan kaki orang pertama, dengan 5 titik
// discovery portofolio. Pasangan darat dari RIXXS — Beneath the Surface (bawah laut).
//
// Query: ?biome=woodlandMeadow|danishCoastalHeath|montaneValley|mediterraneanKarst|
//        borealTaiga|palmLagoon  ?side=120..320  ?hour=6..20  ?day=1..365

import * as THREE from "three/webgpu";
import { Tree } from "@dgreenheck/ez-tree";
import {
  biomeDetailForPreset,
  resolveBiomeDetail,
  createBiome,
  createBiomePostPipeline,
  sampleCanopyCpu,
  type BiomeRecipeId,
} from "webgpu-biome";

const BIOMES: { id: BiomeRecipeId; label: string }[] = [
  { id: "woodlandMeadow", label: "Woodland Meadow" },
  { id: "danishCoastalHeath", label: "Coastal Heath" },
  { id: "montaneValley", label: "Montane Valley" },
  { id: "mediterraneanKarst", label: "Mediterranean Karst" },
  { id: "borealTaiga", label: "Boreal Taiga" },
  { id: "palmLagoon", label: "Palm Lagoon" },
];

const q = new URLSearchParams(location.search);
const num = (k: string, d: number, lo: number, hi: number) =>
  q.has(k) && Number.isFinite(Number(q.get(k)))
    ? Math.min(hi, Math.max(lo, Number(q.get(k))))
    : d;
const recipe: BiomeRecipeId =
  BIOMES.find((b) => b.id === q.get("biome"))?.id ?? "woodlandMeadow";
// Fokus baru Ariiq: SATU biome Woodland besar saja (referensi hutan lumut
// berkabut + cottage). Map gabungan 6 biome tetap ada via ?map=combined.
const combined = q.get("map") === "combined";
const side = num("side", combined ? 200 : 320, 120, 400);
// Siang-sore: cukup miring buat bayangan + modelling, tapi matahari masih tinggi
// supaya langit tetap biru cerah (16.2 kemarin langitnya mendung gelap).
const hour = num("hour", combined ? 15.4 : 8.1, 6, 20); // pagi: sinar miring nembus kanopi
const cloud = num("cloud", combined ? 0.07 : 0.12, 0, 1); // ?cloud=0..1; kecil = langit cerah
const day = Math.round(num("day", 172, 1, 365)); // sekitar solstis musim panas
const postOn = q.get("post") !== "0"; // ?post=0 = render mentah (fallback/debug)
// Mode HD gratis dari library-nya sendiri: ?quality=ultra|balanced|fast
// (default ultra di desktop, balanced di HP) + ?scale= supersampling render.
const qualityParam = q.get("quality");
const quality =
  qualityParam === "ultra" || qualityParam === "balanced" || qualityParam === "fast"
    ? qualityParam
    : null;

const $ = (id: string) => document.getElementById(id)!;
const statusEl = $("status");
const loadingEl = $("loading");
const loadingText = $("loading-text");

// --- Pemilih biome: di map gabungan = teleport ke tile biome itu ---
let teleportTo: ((id: BiomeRecipeId) => void) | null = null;
const pickerBtns = new Map<BiomeRecipeId, HTMLButtonElement>();
const picker = $("biome-picker");
for (const b of BIOMES) {
  const btn = document.createElement("button");
  btn.textContent = b.label;
  btn.className = b.id === recipe ? "active" : "";
  btn.addEventListener("click", () => {
    if (teleportTo) teleportTo(b.id);
    else {
      const next = new URLSearchParams(location.search);
      next.set("biome", b.id);
      location.search = next.toString();
    }
  });
  pickerBtns.set(b.id, btn);
  picker.appendChild(btn);
}

interface Poi {
  id: string;
  title: string;
  body: string;
  bearingDeg: number; // arah dari spawn
  distance: number; // meter dari spawn (target; digeser bila tanahnya buruk)
  x: number;
  z: number;
  group: THREE.Group;
  ring: THREE.Mesh<THREE.RingGeometry, THREE.MeshBasicMaterial>;
  crystal: THREE.Mesh<THREE.OctahedronGeometry, THREE.MeshStandardMaterial>;
  found: boolean;
}

const POI_DEFS = [
  { id: "about", biome: "woodlandMeadow" as BiomeRecipeId, title: "About", bearingDeg: -18, distance: 34,
    body: "Halo, gue Ariiq. Ini versi darat dari dunia RIXXS — placeholder, isi aslinya menyusul." },
  { id: "projects", biome: "mediterraneanKarst" as BiomeRecipeId, title: "Projects", bearingDeg: 38, distance: 52,
    body: "Proyek-proyek pilihan akan berdiri di sini. Placeholder dulu, monolitnya yang penting." },
  { id: "skills", biome: "montaneValley" as BiomeRecipeId, title: "Skills", bearingDeg: 105, distance: 44,
    body: "Keahlian & tools andalan. Nanti diisi daftar aslinya." },
  { id: "interests", biome: "palmLagoon" as BiomeRecipeId, title: "Interests", bearingDeg: -95, distance: 48,
    body: "Hal-hal yang gue suka di luar kode. Placeholder singkat." },
  { id: "contact", biome: "danishCoastalHeath" as BiomeRecipeId, title: "Contact", bearingDeg: 168, distance: 62,
    body: "Cara menghubungi gue akan ditaruh di titik ini." },
];

async function main(): Promise<void> {
  if (!("gpu" in navigator)) {
    loadingText.textContent =
      "Browser ini belum mendukung WebGPU, jadi dunianya belum bisa dimuat. " +
      "Coba Chrome/Edge versi terbaru di desktop atau Android.";
    $("loading-spinner").style.display = "none";
    statusEl.textContent = "WebGPU tidak tersedia.";
    return;
  }

  const canvas = $("scene") as HTMLCanvasElement;
  // Reversed depth: daun & batu jauh tidak flicker. Antialias + DPR maks 2 buat realisme.
  const renderer = new THREE.WebGPURenderer({
    canvas,
    antialias: true,
    reversedDepthBuffer: true,
  });
  if (!combined) picker.style.display = "none"; // satu biome, tidak ada yang dipilih
  const coarse = matchMedia("(pointer: coarse)").matches;
  // Ultra+supersampling kemarin bikin fps anjlok 100 -> 21-30 di mesin Ariiq,
  // jadi default sekarang balanced + resolusi adaptif (naik-turun ikut fps).
  // ?quality=ultra dan ?scale= tetap ada buat yang mau maksa HD.
  const qualityMode = quality ?? (combined ? "balanced" : "ultra");
  let scale = num("scale", 1, 0.5, 2);
  const adaptiveScale = !q.has("scale");
  const applyScale = () => {
    renderer.setPixelRatio(Math.min(devicePixelRatio * scale, coarse ? 1.5 : 2));
    renderer.setSize(innerWidth, innerHeight, false);
  };
  applyScale();
  await renderer.init();

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(
    55, // FOV sedikit lebih sempit: distorsi tepi berkurang, terasa lebih fotografis
    innerWidth / Math.max(1, innerHeight),
    0.08,
    // Far HARUS melewati kubah langit biome (radius 7400). Far 2000 kemarin
    // meng-clip kubahnya: langit asli tidak pernah tergambar, yang terlihat
    // cuma sisa gelap kelabu alias "mendung". Reversed depth menjaga presisi.
    12000,
  );
  camera.rotation.order = "YXZ";

  // Beri overlay loading kesempatan tampil sebelum solve ekosistem yang berat.
  loadingText.textContent = "Menyelesaikan ekosistem… menanam pohon, rumput, dan batu.";
  statusEl.textContent = "Menyelesaikan ekosistem…";
  await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 30)));

  // HD + realistis = preset detail PENUH (ultra: LOD pohon/batu/flora lebih jauh,
  // stochastic bark, grass reach lebih panjang) + post ultra + bayangan daun rumput.
  // Kemarin cuma post-nya yang ultra, LOD-nya masih balanced.
  const postDetail = {
    ...biomeDetailForPreset("ultra").post,
    enabled: postOn,
    toneMapping: "neutral" as const, // default penulis library; ACES bikin langit terlalu gelap
    aoStrength: 0.95,
    bloom: 0.2,
    godRays: combined ? 0.4 : 0.95,
    // Refleksi planar + partikel itu mahal dan nyaris tak terlihat di darat.
    planarReflections: !combined,
    particles: combined ? 0.12 : 0.45,
  };
  interface Tile {
    id: BiomeRecipeId;
    label: string;
    biome: ReturnType<typeof createBiome>;
    ox: number;
    oz: number;
    yOff: number;
  }
  const cols = combined ? 3 : 1;
  const rows = combined ? 2 : 1;
  const tileDefs = combined ? BIOMES : BIOMES.filter((b) => b.id === recipe);
  const tiles: Tile[] = [];
  // Strategi HD-tapi-ngebut: tile tempat pemain berdiri = ultra penuh,
  // tile tetangga = fast (cuma latar), tile jauh disembunyikan. Kualitas
  // yang dilihat mata tetap HD, yang dibayar GPU cuma satu tile mahal.
  const tierDetail = (tier: "ultra" | "fast") =>
    resolveBiomeDetail(biomeDetailForPreset(tier), {
      post: postDetail,
      grass: { leafShadows: tier === "ultra" },
    });
  const tiered = combined && !quality; // ?quality= eksplisit = hormati semua tile
  for (let i = 0; i < tileDefs.length; i++) {
    const def = tileDefs[i];
    loadingText.textContent = combined
      ? `Menanam ${def.label} (${i + 1}/${tileDefs.length})…`
      : "Menyelesaikan ekosistem… menanam pohon, rumput, dan batu.";
    await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 30)));
    const b = createBiome({
      recipe: def.id,
      side,
      look: "real",
      seed: 1337 + i * 7919,
      detail: tiered
        ? tierDetail(def.id === recipe ? "ultra" : "fast")
        : resolveBiomeDetail(biomeDetailForPreset(qualityMode), {
            post: postDetail,
            grass: { leafShadows: true },
            // Di atas ultra: pohon detail-penuh bertahan lebih jauh, impostor
            // (blob low-poly) baru muncul di jarak sangat jauh.
            ...(qualityMode === "ultra"
              ? {
                  trees: { nearPx: 150, farPx: 38, impostorPx: 16, band: 0.3, stochasticBark: true },
                  flora: { rangeScale: 1.6, minScreenPx: 0.3, lodDistance: 48 },
                  rocks: { rangeScale: 1.5, minScreenPx: 0.35, lodDistance: 120 },
                }
              : {}),
          }),
      climate: { hour, day, cloudCover: cloud },
    });
    const atmo = b.climate.atmosphere;
    atmo.rayleigh = Math.min(2, atmo.rayleigh * 1.3);
    atmo.aerialStrength = Math.min(1.4, atmo.aerialStrength * 1.05);
    atmo.sunIntensity = Math.min(2, atmo.sunIntensity * 1.35);
    if (!combined) atmo.hazeDensity = Math.min(3, atmo.hazeDensity * 2.1); // lapisan kabut pagi
    const col = i % cols;
    const row = Math.floor(i / cols);
    const ox = combined ? (col - (cols - 1) / 2) * side : 0;
    const oz = combined ? (row - (rows - 1) / 2) * side : 0;
    // Samakan level dasar tile: pakai persentil-40 tinggi seluruh tile.
    // Rata-rata tepi kemarin bikin tile tetangga melayang jadi lempengan
    // di udara (resep pesisir/pegunungan tepinya ekstrem).
    const heights: number[] = [];
    for (let gx = 0; gx <= 12; gx++)
      for (let gz = 0; gz <= 12; gz++)
        heights.push(
          b.substrate.sampleCpu(-side / 2 + (gx / 12) * side, -side / 2 + (gz / 12) * side).height,
        );
    heights.sort((a, b2) => a - b2);
    const yOff = combined ? -heights[Math.floor(heights.length * 0.4)] : 0;
    b.object.position.set(ox, yOff, oz);
    if (combined) b.horizon.object.visible = false; // horizon 5.5km menutupi tile lain
    if (def.id !== recipe) b.sky.mesh.visible = false; // satu kubah langit saja
    scene.add(b.object);
    tiles.push({ id: def.id, label: def.label, biome: b, ox, oz, yOff });
  }
  const primary = tiles.find((t) => t.id === recipe) ?? tiles[0];
  // Kubah langit primary dilepas ke scene supaya tetap tampil walau tile-nya
  // sedang di-cull karena jauh dari pemain.
  scene.attach(primary.biome.sky.mesh);
  primary.biome.sky.mesh.visible = true;
  const biome = primary.biome;

  // HDR post pipeline resmi library (yang dipakai lab-nya): GTAO, contact shadow,
  // god rays, auto-exposure adaptasi mata, bloom selektif, tone mapping Neutral.
  const post = createBiomePostPipeline(renderer, scene, camera, postDetail);
  $("biome-name").textContent = `${biome.recipe.title} — ${biome.recipe.subtitle}`;

  const tileAt = (x: number, z: number): Tile => {
    if (!combined) return primary;
    const col = Math.min(cols - 1, Math.max(0, Math.floor(x / side + cols / 2)));
    const row = Math.min(rows - 1, Math.max(0, Math.floor(z / side + rows / 2)));
    return tiles[row * cols + col];
  };
  const groundAt = (x: number, z: number) => {
    const tile = tileAt(x, z);
    const s = tile.biome.substrate.sampleCpu(x - tile.ox, z - tile.oz);
    return { ...s, height: s.height + tile.yOff, tile };
  };

  // Spawn di titik vista biome pilihan, tapi setinggi mata manusia.
  const [vistaX, vistaZ, , spawnYaw, spawnPitch] = biome.recipe.vista;
  const spawnX = vistaX + primary.ox;
  const spawnZ = vistaZ + primary.oz;
  const EYE = 1.7;
  const player = {
    x: spawnX,
    z: spawnZ,
    y: groundAt(spawnX, spawnZ).height + EYE,
    yaw: spawnYaw,
    pitch: THREE.MathUtils.clamp(spawnPitch, -0.35, 0.35),
    vx: 0,
    vz: 0,
    bobPhase: 0,
  };
  const boundX = (cols * side) / 2 - 6;
  const boundZ = (rows * side) / 2 - 6;
  teleportTo = (id) => {
    const tile = tiles.find((t) => t.id === id);
    if (!tile) return;
    const [vx, vz, , vyaw, vpitch] = tile.biome.recipe.vista;
    player.x = vx + tile.ox;
    player.z = vz + tile.oz;
    player.y = groundAt(player.x, player.z).height + EYE;
    player.yaw = vyaw;
    player.pitch = THREE.MathUtils.clamp(vpitch, -0.35, 0.35);
    player.vx = 0;
    player.vz = 0;
  };

  // --- Cahaya hanya untuk objek kita (biome memakai shading TSL-nya sendiri) ---
  const sun = new THREE.DirectionalLight(0xfff2dd, 2.4);
  sun.position.set(60, 90, 30);
  scene.add(sun);
  scene.add(new THREE.HemisphereLight(0xbfd9e8, 0x5a6b4a, 0.85));

  // --- Titik discovery: monolit batu ramping + cincin cahaya + kristal melayang ---
  const stoneMat = new THREE.MeshStandardMaterial({
    color: 0x8a8578,
    roughness: 0.95,
    metalness: 0.0,
    flatShading: true,
  });
  const pois: Poi[] = POI_DEFS.map((def) => {
    // Tiap monolit tinggal di biome-nya sendiri (map gabungan) / biome aktif (single).
    const tile = tiles.find((t) => t.id === def.biome) ?? primary;
    const [tvx, tvz, , tvyaw] = tile.biome.recipe.vista;
    const anchorX = tvx + tile.ox;
    const anchorZ = tvz + tile.oz;
    const localBound = side / 2 - 10;
    // Cari tanah yang layak di sekitar target: landai, tidak terlalu basah (hindari air).
    let best = { x: anchorX, z: anchorZ, score: Infinity };
    for (let ring = 0; ring < 6; ring++) {
      for (let step = 0; step < 12; step++) {
        const ang = ((def.bearingDeg + step * 15 * (step % 2 ? 1 : -1)) * Math.PI) / 180;
        const dist = def.distance + ring * 7 * (ring % 2 ? 1 : -1);
        // bearing 0 = arah pandang awal spawn
        const dirX = -Math.sin(tvyaw + ang);
        const dirZ = -Math.cos(tvyaw + ang);
        const x = tile.ox + THREE.MathUtils.clamp(tvx + dirX * dist, -localBound, localBound);
        const z = tile.oz + THREE.MathUtils.clamp(tvz + dirZ * dist, -localBound, localBound);
        const s = groundAt(x, z);
        const score = s.slopeDeg * 2 + Math.max(0, s.moisture - 0.55) * 90 + ring * 4 + step;
        if (score < best.score) best = { x, z, score };
        if (s.slopeDeg < 14 && s.moisture < 0.7) {
          best = { x, z, score };
          ring = 99;
          break;
        }
      }
    }
    const gy = groundAt(best.x, best.z).height;

    const group = new THREE.Group();
    group.position.set(best.x, gy, best.z);

    const monolith = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.55, 3.4, 24), stoneMat);
    monolith.position.y = 1.55;
    monolith.rotation.y = Math.random() * Math.PI;
    group.add(monolith);

    const ring = new THREE.Mesh(
      new THREE.RingGeometry(1.7, 1.95, 48),
      new THREE.MeshBasicMaterial({
        color: 0x9fe8c0,
        transparent: true,
        opacity: 0.75,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
    );
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.06;
    group.add(ring);

    const crystal = new THREE.Mesh(
      new THREE.OctahedronGeometry(0.26),
      new THREE.MeshStandardMaterial({
        color: 0xbff5d4,
        emissive: 0x2f9e6e,
        emissiveIntensity: 1.6,
        roughness: 0.25,
        metalness: 0.1,
        flatShading: true,
      }),
    );
    crystal.position.y = 3.85;
    group.add(crystal);

    scene.add(group);
    return { ...def, x: best.x, z: best.z, group, ring, crystal, found: false };
  });


  // --- Props referensi Ariiq: cottage tepi air, jamur, batu lumut, batang tumbang ---
  if (!combined) {
    let seed = 424242;
    const rng = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const findSpot = (minD: number, maxD: number, moistLo: number, moistHi: number, maxSlope: number) => {
      let best = { x: spawnX + 30, z: spawnZ + 30, score: Infinity };
      for (let i = 0; i < 900; i++) {
        const ang = rng() * Math.PI * 2;
        const dist = minD + rng() * (maxD - minD);
        const x = THREE.MathUtils.clamp(spawnX + Math.cos(ang) * dist, -boundX + 8, boundX - 8);
        const z = THREE.MathUtils.clamp(spawnZ + Math.sin(ang) * dist, -boundZ + 8, boundZ - 8);
        const sm = groundAt(x, z);
        const score =
          Math.max(0, moistLo - sm.moisture) * 120 +
          Math.max(0, sm.moisture - moistHi) * 120 +
          Math.max(0, sm.slopeDeg - maxSlope) * 3 +
          dist * 0.05;
        if (score < best.score) best = { x, z, score };
      }
      return best;
    };

    // Cottage: alas batu, dinding kayu, atap curam, jendela menyala hangat.
    const cottageSpot = findSpot(34, 72, 0.42, 0.78, 12);
    const cottage = new THREE.Group();
    const cy = groundAt(cottageSpot.x, cottageSpot.z).height;
    cottage.position.set(cottageSpot.x, cy - 0.15, cottageSpot.z);
    cottage.rotation.y = Math.atan2(spawnX - cottageSpot.x, spawnZ - cottageSpot.z);
    const makeTex = (draw: (g: CanvasRenderingContext2D, w: number, h: number) => void) => {
      const cv = document.createElement("canvas");
      cv.width = cv.height = 256;
      draw(cv.getContext("2d")!, 256, 256);
      const tex = new THREE.CanvasTexture(cv);
      tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = 8;
      return tex;
    };
    const plankTex = makeTex((g, w, h) => {
      g.fillStyle = "#6a4c34"; g.fillRect(0, 0, w, h);
      for (let y = 0; y < h; y += 32) {
        g.fillStyle = `rgba(${40 + Math.random() * 30},${26 + Math.random() * 18},14,0.55)`;
        g.fillRect(0, y, w, 3);
        for (let i = 0; i < 64; i++) {
          g.strokeStyle = `rgba(30,20,10,${0.12 + Math.random() * 0.2})`;
          g.beginPath();
          const yy = y + 4 + Math.random() * 26;
          g.moveTo(0, yy); g.bezierCurveTo(w * 0.3, yy + 3, w * 0.7, yy - 3, w, yy);
          g.stroke();
        }
      }
    });
    plankTex.repeat.set(3, 2);
    const stoneTex = makeTex((g, w, h) => {
      g.fillStyle = "#57534b"; g.fillRect(0, 0, w, h);
      for (let i = 0; i < 90; i++) {
        const x = Math.random() * w, y = Math.random() * h, r = 12 + Math.random() * 30;
        g.fillStyle = `rgb(${95 + Math.random() * 45},${90 + Math.random() * 38},${78 + Math.random() * 30})`;
        g.beginPath(); g.ellipse(x, y, r, r * 0.72, Math.random() * 3, 0, 7); g.fill();
        g.strokeStyle = "rgba(35,32,26,0.7)"; g.stroke();
      }
    });
    stoneTex.repeat.set(3, 1);
    const shingleTex = makeTex((g, w, h) => {
      g.fillStyle = "#26222b"; g.fillRect(0, 0, w, h);
      for (let y = 0; y < h; y += 26)
        for (let x = -20; x < w; x += 36) {
          g.fillStyle = `rgb(${42 + Math.random() * 22},${38 + Math.random() * 18},${48 + Math.random() * 22})`;
          g.fillRect(x + ((y / 26) % 2) * 18, y, 34, 24);
        }
    });
    shingleTex.repeat.set(4, 3);
    const stone = new THREE.MeshStandardMaterial({ map: stoneTex, roughness: 1 });
    const timber = new THREE.MeshStandardMaterial({ map: plankTex, roughness: 0.95 });
    const darkWood = new THREE.MeshStandardMaterial({ color: 0x3d2c20, roughness: 1 });
    const roofMat = new THREE.MeshStandardMaterial({ map: shingleTex, roughness: 0.9 });
    const glowMat = new THREE.MeshStandardMaterial({
      color: 0xffd9a0, emissive: 0xff9a3c, emissiveIntensity: 0.55, roughness: 0.25, transparent: true, opacity: 0.62,
    });
    const addBox = (mat: THREE.Material, w: number, h: number, d: number, x: number, y: number, z: number, ry = 0) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
      m.position.set(x, y, z);
      m.rotation.y = ry;
      m.castShadow = true;
      m.receiveShadow = true;
      cottage.add(m);
      return m;
    };
    // Denah: 7 x 5.6 m, dinding tebal 0.24, pintu di x=0.9 dinding depan (z=+2.8).
    addBox(stone, 7.6, 0.7, 6.2, 0, 0.35, 0); // alas batu
    addBox(timber, 7, 0.18, 5.6, 0, 0.79, 0); // lantai kayu
    const W = 3.5, D = 2.8, H = 3.1, T = 0.24, baseY = 0.88;
    // Dinding belakang + samping utuh, depan bersegmen (lubang pintu & jendela).
    addBox(timber, 7, H, T, 0, baseY + H / 2, -D);
    addBox(timber, T, H, 5.6, -W, baseY + H / 2, 0);
    addBox(timber, T, H, 5.6, W, baseY + H / 2, 0);
    // depan: kiri jendela (-2.3), pintu (0.9), kanan jendela (2.6)
    addBox(timber, 1.55, H, T, -2.72, baseY + H / 2, D);
    addBox(timber, 1.15, 1.05, T, -1.65, baseY + 0.52, D); // bawah jendela kiri
    addBox(timber, 1.15, 0.75, T, -1.65, baseY + H - 0.37, D); // atas jendela kiri
    addBox(timber, 1.35, H, T, -0.4, baseY + H / 2, D);
    addBox(timber, 1.2, 0.8, T, 0.9, baseY + H - 0.4, D); // atas pintu
    addBox(timber, 0.75, H, T, 1.87, baseY + H / 2, D);
    addBox(timber, 1.1, 1.05, T, 2.8, baseY + 0.52, D);
    addBox(timber, 1.1, 0.75, T, 2.8, baseY + H - 0.37, D);
    // Balok timber frame eksterior
    for (const bx of [-3.4, -1.7, 0, 1.7, 3.4]) addBox(darkWood, 0.22, H, 0.1, bx, baseY + H / 2, D + 0.14);
    addBox(darkWood, 7.1, 0.24, 0.1, 0, baseY + H - 0.1, D + 0.14);
    addBox(darkWood, 7.1, 0.24, 0.1, 0, baseY + 0.12, D + 0.14);
    // Jendela: kaca menyala + kusen + palang silang + kotak bunga
    const windowAt = (x: number, y: number, z: number, ry = 0) => {
      const g = new THREE.Group();
      g.position.set(x, y, z);
      g.rotation.y = ry;
      const glass = new THREE.Mesh(new THREE.BoxGeometry(1.1, 1.3, 0.06), glowMat);
      g.add(glass);
      const frameM = darkWood;
      for (const [w, h, fx, fy] of [[1.26, 0.1, 0, 0.7], [1.26, 0.1, 0, -0.7], [0.1, 1.5, -0.63, 0], [0.1, 1.5, 0.63, 0], [0.06, 1.3, 0, 0], [1.1, 0.06, 0, 0]] as const) {
        const f = new THREE.Mesh(new THREE.BoxGeometry(w, h, 0.12), frameM);
        f.position.set(fx, fy, 0.02);
        g.add(f);
      }
      const box = new THREE.Mesh(new THREE.BoxGeometry(1.3, 0.24, 0.3), darkWood);
      box.position.set(0, -0.88, 0.18);
      g.add(box);
      for (let i = 0; i < 7; i++) {
        const fl = new THREE.Mesh(
          new THREE.IcosahedronGeometry(0.055, 0),
          new THREE.MeshStandardMaterial({ color: [0xd94f6a, 0xe8e3f0, 0x7a9e4f][i % 3], roughness: 0.8 }),
        );
        fl.position.set(-0.5 + i * 0.17, -0.7, 0.2);
        g.add(fl);
        const leaf = new THREE.Mesh(
          new THREE.IcosahedronGeometry(0.09, 0),
          new THREE.MeshStandardMaterial({ color: 0x46683a, roughness: 1, flatShading: true }),
        );
        leaf.scale.y = 0.6;
        leaf.position.set(-0.58 + i * 0.17, -0.78, 0.16);
        g.add(leaf);
      }
      cottage.add(g);
    };
    windowAt(-1.65, baseY + 1.72, D);
    windowAt(2.8, baseY + 1.72, D);
    windowAt(-W, baseY + 1.72, 0.6, Math.PI / 2);
    windowAt(W, baseY + 1.72, -0.6, Math.PI / 2);
    windowAt(-1.4, baseY + 1.72, -D, Math.PI);
    // Lantai 2 (loteng) + atap curam
    addBox(timber, 5.6, 2.2, 4.8, -0.4, baseY + H + 1.1, 0);
    windowAt(-0.4, baseY + H + 1.25, 2.42);
    const roof = new THREE.Mesh(new THREE.CylinderGeometry(0.01, 4.6, 3.4, 4, 1), roofMat);
    roof.position.set(-0.4, baseY + H + 2.2 + 1.7, 0);
    roof.rotation.y = Math.PI / 4;
    roof.scale.set(1.3, 1, 1.08);
    roof.castShadow = true;
    cottage.add(roof);
    const roof2 = new THREE.Mesh(new THREE.CylinderGeometry(0.01, 3.2, 2.4, 4, 1), roofMat);
    roof2.position.set(2.7, baseY + H + 0.9, 0.6);
    roof2.rotation.y = Math.PI / 4;
    roof2.castShadow = true;
    cottage.add(roof2);
    addBox(stone, 0.9, 3.6, 0.9, 2.1, baseY + H + 2.4, -1.4); // cerobong
    addBox(darkWood, 2.6, 0.16, 1.6, 0.9, 0.72, D + 0.9); // teras
    for (const px of [-0.25, 2.05]) addBox(darkWood, 0.16, 2.5, 0.16, px, 1.95, D + 1.55);
    const porchRoof = addBox(roofMat, 2.9, 0.12, 1.9, 0.9, 3.35, D + 0.85);
    porchRoof.rotation.x = 0.28;
    // Pintu berengsel (bisa dibuka pakai E)
    const doorPivot = new THREE.Group();
    doorPivot.position.set(0.32, baseY, D);
    const door = new THREE.Mesh(new THREE.BoxGeometry(1.16, 2.3, 0.09), darkWood);
    door.position.set(0.58, 1.15, 0);
    door.castShadow = true;
    doorPivot.add(door);
    const knob = new THREE.Mesh(
      new THREE.SphereGeometry(0.06, 10, 8),
      new THREE.MeshStandardMaterial({ color: 0xc9a24a, metalness: 0.85, roughness: 0.35 }),
    );
    knob.position.set(1.02, 1.1, 0.1);
    doorPivot.add(knob);
    const doorWin = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.6, 0.11), glowMat);
    doorWin.position.set(0.58, 1.72, 0);
    doorPivot.add(doorWin);
    cottage.add(doorPivot);
    // --- Interior ---
    const rug = new THREE.Mesh(
      new THREE.CircleGeometry(1.5, 28),
      new THREE.MeshStandardMaterial({ color: 0x7a3b34, roughness: 1 }),
    );
    rug.rotation.x = -Math.PI / 2;
    rug.position.set(-0.6, baseY + 0.02, 0.3);
    cottage.add(rug);
    // Perapian batu + api
    addBox(stone, 1.7, 2.6, 0.7, -2.9, baseY + 1.3, -1.9);
    addBox(new THREE.MeshStandardMaterial({ color: 0x1c1512, roughness: 1 }), 0.95, 0.95, 0.2, -2.9, baseY + 0.55, -1.52);
    for (const [lx, rz] of [[-3.05, 0.5], [-2.78, -0.4], [-2.92, 1.2]] as const) {
      const log = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.08, 0.72, 8), darkWood);
      log.rotation.set(Math.PI / 2, 0, rz);
      log.position.set(lx, baseY + 0.16, -1.48);
      cottage.add(log);
    }
    const fire = new THREE.Group() as unknown as THREE.Mesh;
    for (const [r, h, col, ei, ox] of [
      [0.36, 0.95, 0xff6a1a, 2.6, 0], [0.24, 0.78, 0xffa63c, 3.4, 0.07], [0.13, 0.55, 0xffe6a8, 4.2, -0.05],
    ] as const) {
      const flame = new THREE.Mesh(
        new THREE.ConeGeometry(r, h, 9),
        new THREE.MeshStandardMaterial({
          color: col, emissive: col, emissiveIntensity: ei,
          transparent: true, opacity: 0.82, roughness: 1,
        }),
      );
      flame.position.set(ox, h / 2, 0);
      (fire as unknown as THREE.Group).add(flame);
    }
    fire.position.set(-2.9, baseY + 0.14, -1.45);
    cottage.add(fire);
    const fireLight = new THREE.PointLight(0xff8a3c, 26, 15, 1.7);
    fireLight.position.set(-2.6, baseY + 1.1, -1.1);
    cottage.add(fireLight);
    // Meja + kursi
    addBox(darkWood, 1.7, 0.09, 0.95, 0.4, baseY + 0.78, -0.7);
    for (const [lx, lz] of [[-0.35, -1.05], [1.15, -1.05], [-0.35, -0.35], [1.15, -0.35]] as const)
      addBox(darkWood, 0.09, 0.78, 0.09, lx, baseY + 0.39, lz);
    for (const cx of [-0.1, 0.9]) {
      addBox(darkWood, 0.46, 0.07, 0.44, cx, baseY + 0.47, -1.45);
      addBox(darkWood, 0.46, 0.65, 0.07, cx, baseY + 0.82, -1.66);
    }
    const candle = new THREE.Mesh(
      new THREE.CylinderGeometry(0.035, 0.045, 0.22, 10),
      new THREE.MeshStandardMaterial({ color: 0xf5ecd8, emissive: 0xffc37a, emissiveIntensity: 0.9 }),
    );
    candle.position.set(0.4, baseY + 0.94, -0.7);
    cottage.add(candle);
    // Tempat tidur
    addBox(darkWood, 1.25, 0.42, 2.2, 2.65, baseY + 0.28, -1.45);
    addBox(new THREE.MeshStandardMaterial({ color: 0xe8e0cc, roughness: 1 }), 1.15, 0.22, 2.05, 2.65, baseY + 0.58, -1.45);
    addBox(new THREE.MeshStandardMaterial({ color: 0x5d7350, roughness: 1 }), 1.18, 0.14, 1.35, 2.65, baseY + 0.66, -1.05);
    addBox(new THREE.MeshStandardMaterial({ color: 0xf2ead8, roughness: 1 }), 0.75, 0.16, 0.45, 2.65, baseY + 0.72, -2.25);
    // Rak buku
    addBox(darkWood, 1.5, 1.9, 0.32, 1.9, baseY + 0.95, -2.55);
    for (let shelf = 0; shelf < 3; shelf++)
      for (let i = 0; i < 9; i++) {
        const book = addBox(
          new THREE.MeshStandardMaterial({ color: [0x8a3b34, 0x3d5a73, 0x5d7350, 0xb08a4a, 0x6a4a73][(i + shelf) % 5], roughness: 0.9 }),
          0.11, 0.34 + ((i * 37) % 10) / 60, 0.2,
          1.32 + i * 0.145, baseY + 0.42 + shelf * 0.58, -2.36,
        );
        book.castShadow = false;
      }
    addBox(timber, 7, 0.18, 5.6, 0, baseY + H + 0.09, 0); // plafon
    // Balok langit-langit
    for (const bx of [-2.4, -0.8, 0.8, 2.4]) addBox(darkWood, 0.18, 0.22, 5.6, bx, baseY + H - 0.12, 0);
    for (const lx of [-0.25, 2.05]) {
      const lantern = new THREE.Mesh(
        new THREE.BoxGeometry(0.17, 0.24, 0.17),
        new THREE.MeshStandardMaterial({ color: 0xffc37a, emissive: 0xff9a3c, emissiveIntensity: 2.2 }),
      );
      lantern.position.set(lx, 2.55, D + 1.55);
      cottage.add(lantern);
      addBox(darkWood, 0.24, 0.05, 0.24, lx, 2.7, D + 1.55);
    }
    const lamp = new THREE.PointLight(0xffa050, 22, 22, 1.8);
    lamp.position.set(0.9, 3.1, D + 1.6);
    cottage.add(lamp);
    const innerLamp = new THREE.PointLight(0xffc37a, 16, 13, 1.8);
    innerLamp.position.set(0.2, baseY + 2.5, 0);
    cottage.add(innerLamp);
    // Ivy di dinding
    for (let i = 0; i < 64; i++) {
      const ivy = new THREE.Mesh(
        new THREE.IcosahedronGeometry(0.13 + rng() * 0.2, 0),
        new THREE.MeshStandardMaterial({ color: [0x3c5c33, 0x4d7040, 0x2f4d2c][i % 3], roughness: 1, flatShading: true }),
      );
      ivy.scale.set(1, 0.8, 0.4);
      ivy.position.set(-3.3 + rng() * 2.2, 0.8 + rng() * 3.4, D + 0.16);
      cottage.add(ivy);
    }
    scene.add(cottage);
    (window as unknown as { __cottage?: object }).__cottage = {
      x: cottageSpot.x, z: cottageSpot.z, rot: cottage.rotation.y, baseY: cy - 0.15 + baseY,
      doorPivot, fire, fireLight, open: false, angle: 0,
    };
    const aboutPoi = pois.find((poi) => poi.id === "about");
    if (aboutPoi) {
      const front = new THREE.Vector3(-2.4, 0, 6.8).applyAxisAngle(
        new THREE.Vector3(0, 1, 0), cottage.rotation.y,
      );
      aboutPoi.x = cottageSpot.x + front.x;
      aboutPoi.z = cottageSpot.z + front.z;
      aboutPoi.group.position.set(
        aboutPoi.x, groundAt(aboutPoi.x, aboutPoi.z).height, aboutPoi.z,
      );
    }
    // Jalan setapak batu dari teras cottage.
    const pathMat = new THREE.MeshStandardMaterial({ color: 0x8b8578, roughness: 1, flatShading: true });
    for (let i = 0; i < 9; i++) {
      const local = new THREE.Vector3(0.9 + Math.sin(i * 1.3) * 0.5, 0, 4.6 + i * 1.35);
      local.applyAxisAngle(new THREE.Vector3(0, 1, 0), cottage.rotation.y);
      const px = cottageSpot.x + local.x;
      const pz = cottageSpot.z + local.z;
      const slab = new THREE.Mesh(new THREE.CylinderGeometry(0.55 + rng() * 0.3, 0.65, 0.14, 7), pathMat);
      slab.position.set(px, groundAt(px, pz).height + 0.05, pz);
      slab.rotation.y = rng() * Math.PI;
      scene.add(slab);
    }


    const m4 = new THREE.Matrix4();
    const quat = new THREE.Quaternion();

    // --- Hutan hero ez-tree: pohon bercabang asli, instanced per arketipe ---
    // Pohon blob biome disembunyikan; tanah/rumput/flora/batu biome tetap.
    primary.biome.trees.object.visible = false;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    sun.shadow.camera.left = -70;
    sun.shadow.camera.right = 70;
    sun.shadow.camera.top = 70;
    sun.shadow.camera.bottom = -70;
    sun.shadow.camera.near = 10;
    sun.shadow.camera.far = 260;
    sun.shadow.bias = -0.0006;
    scene.fog = new THREE.FogExp2(0xd4e2d2, 0.0026);

    const archetypes: [string, number][] = [
      ["Oak Large", 90], ["Oak Medium", 80], ["Ash Large", 70],
      ["Aspen Large", 60], ["Pine Large", 50], ["Ash Medium", 70],
    ];
    let heroTrees = 0;
    for (const [preset, count] of archetypes) {
      const tree = new Tree();
      tree.loadPreset(preset);
      tree.options.seed = 1000 + heroTrees * 131;
      tree.generate();
      const placements: { x: number; y: number; z: number; s: number; ry: number }[] = [];
      let guard = 0;
      while (placements.length < count && guard++ < count * 40) {
        const x = (rng() - 0.5) * (side - 16);
        const z = (rng() - 0.5) * (side - 16);
        if (Math.hypot(x - spawnX, z - spawnZ) < 8) continue;
        if (Math.hypot(x - cottageSpot.x, z - cottageSpot.z) < 11) continue;
        const sm = groundAt(x, z);
        if (sm.moisture < 0.22 || sm.slopeDeg > 30) continue;
        placements.push({ x, y: sm.height - 0.3, z, s: 0.85 + rng() * 0.75, ry: rng() * Math.PI * 2 });
      }
      for (const mesh of [tree.branchesMesh, tree.leavesMesh]) {
        const im = new THREE.InstancedMesh(mesh.geometry, mesh.material, placements.length);
        placements.forEach((pl, i) => {
          quat.setFromEuler(new THREE.Euler(0, pl.ry, 0));
          m4.compose(new THREE.Vector3(pl.x, pl.y, pl.z), quat, new THREE.Vector3(pl.s, pl.s * (0.95 + rng() * 0.25), pl.s));
          im.setMatrixAt(i, m4);
        });
        im.castShadow = true;
        im.receiveShadow = true;
        scene.add(im);
      }
      heroTrees += placements.length;
    }
    statusEl.dataset.heroTrees = String(heroTrees);

    // --- Light shaft palsu di celah kanopi (additive, miring ikut matahari) ---
    const shaftMat = new THREE.MeshBasicMaterial({
      color: 0xfff3cf, transparent: true, opacity: 0.02,
      blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, fog: false,
    });
    const shaftGeo = new THREE.CylinderGeometry(0.45, 1.5, 30, 12, 1, true);
    for (let i = 0; i < 18; i++) {
      const spot = findSpot(16, 120, 0.3, 0.95, 26);
      const shaft = new THREE.Mesh(shaftGeo, shaftMat);
      const gy = groundAt(spot.x, spot.z).height;
      shaft.position.set(spot.x, gy + 13, spot.z);
      shaft.rotation.z = 0.42; // miring searah sinar pagi
      shaft.rotation.x = 0.12;
      shaft.scale.setScalar(0.7 + rng() * 1.3);
      scene.add(shaft);
    }

    // --- Daun jatuh + spora melayang di sekitar pemain ---
    const moteCount = 900;
    const motePos = new Float32Array(moteCount * 3);
    for (let i = 0; i < moteCount; i++) {
      motePos[i * 3] = spawnX + (rng() - 0.5) * 90;
      motePos[i * 3 + 1] = groundAt(motePos[i * 3], spawnZ).height + rng() * 14;
      motePos[i * 3 + 2] = spawnZ + (rng() - 0.5) * 90;
    }
    const moteGeo = new THREE.BufferGeometry();
    moteGeo.setAttribute("position", new THREE.BufferAttribute(motePos, 3));
    const motes = new THREE.Points(
      moteGeo,
      new THREE.PointsMaterial({
        color: 0xffe9b8, size: 0.11, transparent: true, opacity: 0.5,
        blending: THREE.AdditiveBlending, depthWrite: false,
      }),
    );
    scene.add(motes);
    (window as unknown as { __motes?: THREE.Points }).__motes = motes;

    // Jamur payung merah (instanced): batang + tudung.
    const shroomSpots: { x: number; y: number; z: number; s: number }[] = [];
    for (let c = 0; c < 26; c++) {
      const spot = findSpot(8, 110, 0.5, 0.95, 24);
      const n = 2 + Math.floor(rng() * 4);
      for (let i = 0; i < n; i++) {
        const x = spot.x + (rng() - 0.5) * 2.4;
        const z = spot.z + (rng() - 0.5) * 2.4;
        shroomSpots.push({ x, y: groundAt(x, z).height, z, s: 0.5 + rng() * 1.1 });
      }
    }
    const stemIM = new THREE.InstancedMesh(
      new THREE.CylinderGeometry(0.05, 0.075, 0.42, 12),
      new THREE.MeshStandardMaterial({ color: 0xf2ead8, roughness: 0.9 }),
      shroomSpots.length,
    );
    const capIM = new THREE.InstancedMesh(
      new THREE.SphereGeometry(0.24, 24, 14, 0, Math.PI * 2, 0, Math.PI / 2),
      new THREE.MeshStandardMaterial({ color: 0xc22418, roughness: 0.55 }),
      shroomSpots.length,
    );
    shroomSpots.forEach((sp, i) => {
      m4.compose(new THREE.Vector3(sp.x, sp.y + 0.21 * sp.s, sp.z), quat, new THREE.Vector3(sp.s, sp.s, sp.s));
      stemIM.setMatrixAt(i, m4);
      m4.compose(new THREE.Vector3(sp.x, sp.y + 0.4 * sp.s, sp.z), quat, new THREE.Vector3(sp.s, sp.s * 0.75, sp.s));
      capIM.setMatrixAt(i, m4);
    });
    scene.add(stemIM, capIM);

    // Batu lumut besar (instanced dodecahedron hijau).
    const rockGeo = new THREE.IcosahedronGeometry(1, 3);
    {
      const pos = rockGeo.attributes.position;
      const v = new THREE.Vector3();
      for (let i = 0; i < pos.count; i++) {
        v.fromBufferAttribute(pos, i);
        const n = 1 + 0.16 * Math.sin(v.x * 5.1) * Math.cos(v.y * 4.3) + 0.1 * Math.sin(v.z * 7.7);
        v.multiplyScalar(n);
        pos.setXYZ(i, v.x, v.y, v.z);
      }
      rockGeo.computeVertexNormals();
    }
    const rockIM = new THREE.InstancedMesh(
      rockGeo,
      new THREE.MeshStandardMaterial({ color: 0x4a6b35, roughness: 1 }),
      70,
    );
    for (let i = 0; i < 70; i++) {
      const spot = findSpot(20, 130, 0.35, 0.95, 30);
      const s = 0.45 + rng() * 1.25;
      quat.setFromEuler(new THREE.Euler(rng() * 0.6, rng() * Math.PI * 2, rng() * 0.6));
      m4.compose(
        new THREE.Vector3(spot.x, groundAt(spot.x, spot.z).height + s * 0.32, spot.z),
        quat,
        new THREE.Vector3(s, s * (0.62 + rng() * 0.3), s),
      );
      rockIM.setMatrixAt(i, m4);
    }
    scene.add(rockIM);

    // Batang pohon tumbang melintang di titik basah (referensi sungai).
    for (let i = 0; i < 5; i++) {
      const spot = findSpot(14, 100, 0.55, 0.98, 20);
      const len = 7 + rng() * 6;
      const log = new THREE.Mesh(
        new THREE.CylinderGeometry(0.22, 0.34, len, 18),
        new THREE.MeshStandardMaterial({ color: 0x6b4e33, roughness: 1 }),
      );
      const gy = groundAt(spot.x, spot.z).height;
      log.position.set(spot.x, gy + 0.55, spot.z);
      log.rotation.set(0, rng() * Math.PI * 2, Math.PI / 2 - 0.06);
      scene.add(log);
    }
  }

  // --- Input: keyboard ---
  const keys = new Set<string>();
  addEventListener("keydown", (e) => keys.add(e.code));
  addEventListener("keyup", (e) => keys.delete(e.code));
  addEventListener("blur", () => keys.clear());

  // --- Input: drag look (mouse + sentuh di canvas) ---
  let lookPointer: number | null = null;
  let lastLX = 0;
  let lastLY = 0;
  canvas.addEventListener("pointerdown", (e) => {
    if (lookPointer !== null) return;
    lookPointer = e.pointerId;
    lastLX = e.clientX;
    lastLY = e.clientY;
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener("pointermove", (e) => {
    if (e.pointerId !== lookPointer) return;
    player.yaw -= (e.clientX - lastLX) * 0.0034;
    player.pitch = THREE.MathUtils.clamp(
      player.pitch - (e.clientY - lastLY) * 0.0034,
      -1.35,
      1.35,
    );
    lastLX = e.clientX;
    lastLY = e.clientY;
  });
  const endLook = (e: PointerEvent) => {
    if (e.pointerId === lookPointer) lookPointer = null;
  };
  canvas.addEventListener("pointerup", endLook);
  canvas.addEventListener("pointercancel", endLook);

  // --- Input: joystick virtual (tampil hanya di pointer coarse via CSS) ---
  const joy = $("joystick");
  const nub = joy.querySelector(".nub") as HTMLElement;
  const joyVec = { x: 0, y: 0 };
  let joyPointer: number | null = null;
  const joyMove = (e: PointerEvent) => {
    const r = joy.getBoundingClientRect();
    let dx = e.clientX - (r.left + r.width / 2);
    let dy = e.clientY - (r.top + r.height / 2);
    const max = r.width / 2 - 8;
    const len = Math.hypot(dx, dy);
    if (len > max) {
      dx = (dx / len) * max;
      dy = (dy / len) * max;
    }
    joyVec.x = dx / max;
    joyVec.y = dy / max;
    nub.style.transform = `translate(calc(-50% + ${dx}px), calc(-50% + ${dy}px))`;
  };
  joy.addEventListener("pointerdown", (e) => {
    joyPointer = e.pointerId;
    joy.setPointerCapture(e.pointerId);
    joyMove(e);
  });
  joy.addEventListener("pointermove", (e) => {
    if (e.pointerId === joyPointer) joyMove(e);
  });
  const joyEnd = (e: PointerEvent) => {
    if (e.pointerId !== joyPointer) return;
    joyPointer = null;
    joyVec.x = 0;
    joyVec.y = 0;
    nub.style.transform = "translate(-50%, -50%)";
  };
  joy.addEventListener("pointerup", joyEnd);
  joy.addEventListener("pointercancel", joyEnd);

  addEventListener("resize", () => {
    renderer.setSize(innerWidth, innerHeight, false);
    camera.aspect = innerWidth / Math.max(1, innerHeight);
    camera.updateProjectionMatrix();
  });

  // --- Panel discovery ---
  const panel = $("panel");
  const discoveredEl = $("discovered");
  let foundCount = 0;
  let panelPoi: Poi | null = null;

  // --- Loading selesai saat foto-foto library termuat ---
  let photosNote = "memuat foto…";
  const readyTimeout = new Promise<boolean>((r) => setTimeout(() => r(false), 90000)); // 6 biome, foto AVIF banyak
  void Promise.race([Promise.all(tiles.map((t) => t.biome.ready)).then(() => true), readyTimeout]).then((ok) => {
    photosNote = ok ? "foto termuat" : "look prosedural";
    loadingEl.classList.add("hide");
    setTimeout(() => (loadingEl.style.display = "none"), 700);
  });

  const stats = {
    treeCount: tiles.reduce((a, t) => a + t.biome.stats.treeCount, 0),
    rockCount: tiles.reduce((a, t) => a + t.biome.stats.rockCount, 0),
    floraCount: tiles.reduce((a, t) => a + t.biome.stats.floraCount, 0),
  };
  let lastTileId: BiomeRecipeId | null = null;
  let frameNo = 0;
  let frames = 0;
  let lastReport = performance.now();
  let lastNow = performance.now();

  const promptEl = document.createElement("div");
  promptEl.style.cssText =
    "position:fixed;left:50%;bottom:176px;transform:translateX(-50%);padding:8px 16px;" +
    "border-radius:999px;background:rgba(20,28,22,.55);color:#eafff0;backdrop-filter:blur(10px);" +
    "font:600 14px system-ui;display:none;z-index:30;pointer-events:none";
  document.body.appendChild(promptEl);
  let eWasDown = false;

  renderer.setAnimationLoop((now: number) => {
    const dt = Math.min(0.05, Math.max(0.001, (now - lastNow) / 1000));
    lastNow = now;
    const t = now / 1000;

    // Arah gerak relatif yaw kamera.
    let fwd = 0;
    let strafe = 0;
    if (keys.has("KeyW") || keys.has("ArrowUp")) fwd += 1;
    if (keys.has("KeyS") || keys.has("ArrowDown")) fwd -= 1;
    if (keys.has("KeyD") || keys.has("ArrowRight")) strafe += 1;
    if (keys.has("KeyA") || keys.has("ArrowLeft")) strafe -= 1;
    fwd += -joyVec.y;
    strafe += joyVec.x;
    const mag = Math.hypot(fwd, strafe);
    if (mag > 1) {
      fwd /= mag;
      strafe /= mag;
    }
    const sprint = keys.has("ShiftLeft") || keys.has("ShiftRight");
    const speed = sprint ? 16 : 6.5; // map gabungan 600x400 m, jalan harus lebih ngebut
    const sinY = Math.sin(player.yaw);
    const cosY = Math.cos(player.yaw);
    const targetVx = (-sinY * fwd + cosY * strafe) * speed;
    const targetVz = (-cosY * fwd - sinY * strafe) * speed;
    const blend = 1 - Math.exp(-dt * 8);
    player.vx += (targetVx - player.vx) * blend;
    player.vz += (targetVz - player.vz) * blend;
    player.x = THREE.MathUtils.clamp(player.x + player.vx * dt, -boundX, boundX);
    player.z = THREE.MathUtils.clamp(player.z + player.vz * dt, -boundZ, boundZ);

    // --- Cottage: pintu E + collision dinding + lantai interior ---
    type CottageState = {
      x: number; z: number; rot: number; baseY: number;
      doorPivot: THREE.Group; fire: THREE.Mesh; fireLight: THREE.PointLight;
      open: boolean; angle: number;
    };
    const cot = (window as unknown as { __cottage?: CottageState }).__cottage;
    let floorY: number | null = null;
    if (cot) {
      const dx = player.x - cot.x;
      const dz = player.z - cot.z;
      const cos = Math.cos(cot.rot);
      const sin = Math.sin(cot.rot);
      let lx = cos * dx - sin * dz;
      let lz = sin * dx + cos * dz;
      const doorDist = Math.hypot(lx - 0.9, lz - 2.8);
      promptEl.style.display = doorDist < 2.4 ? "block" : "none";
      promptEl.textContent = cot.open ? "E — tutup pintu" : "E — buka pintu";
      const eDown = keys.has("KeyE");
      if (eDown && !eWasDown && doorDist < 2.4) cot.open = !cot.open;
      eWasDown = eDown;
      cot.angle += ((cot.open ? -1.85 : 0) - cot.angle) * Math.min(1, dt * 6);
      cot.doorPivot.rotation.y = cot.angle;
      cot.fire.scale.y = 1 + Math.sin(t * 11) * 0.16 + Math.sin(t * 23) * 0.08;
      cot.fireLight.intensity = 24 + Math.sin(t * 13) * 5 + Math.sin(t * 29) * 3;
      const walls: [number, number, number, number][] = [
        [-3.62, -2.92, 3.62, -2.68], [-3.62, -2.8, -3.38, 2.8], [3.38, -2.8, 3.62, 2.8],
        [-3.5, 2.68, 0.32, 2.92], [1.48, 2.68, 3.5, 2.92],
      ];
      if (!cot.open && Math.abs(cot.angle) < 0.4) walls.push([0.32, 2.68, 1.48, 2.92]);
      const R = 0.36;
      for (const [x1, z1, x2, z2] of walls) {
        const cxp = Math.max(x1, Math.min(x2, lx));
        const czp = Math.max(z1, Math.min(z2, lz));
        const ddx = lx - cxp;
        const ddz = lz - czp;
        const d2 = ddx * ddx + ddz * ddz;
        if (d2 < R * R) {
          if (d2 > 1e-6) {
            const d = Math.sqrt(d2);
            lx = cxp + (ddx / d) * R;
            lz = czp + (ddz / d) * R;
          } else {
            lz = z2 + R;
          }
        }
      }
      player.x = cot.x + cos * lx + sin * lz;
      player.z = cot.z - sin * lx + cos * lz;
      if (Math.abs(lx) < 3.5 && Math.abs(lz) < 2.8) floorY = cot.baseY;
    }

    // Ikuti tanah dengan smoothing + head-bob sangat halus.
    const groundY = (floorY ?? groundAt(player.x, player.z).height) + EYE;
    player.y += (groundY - player.y) * (1 - Math.exp(-dt * 10));
    const planarSpeed = Math.hypot(player.vx, player.vz);
    player.bobPhase += planarSpeed * dt * 1.55;
    const bob = Math.sin(player.bobPhase * 2) * 0.028 * Math.min(1, planarSpeed / 5);

    camera.position.set(player.x, player.y + bob, player.z);
    camera.rotation.set(player.pitch, player.yaw, 0);
    camera.updateMatrixWorld();

    const motes = (window as unknown as { __motes?: THREE.Points }).__motes;
    if (motes) {
      const arr = (motes.geometry.attributes.position as THREE.BufferAttribute).array as Float32Array;
      for (let i = 0; i < arr.length; i += 3) {
        arr[i] += Math.sin(t * 0.7 + i) * dt * 0.55;
        arr[i + 1] -= dt * (0.22 + (i % 7) * 0.03);
        arr[i + 2] += Math.cos(t * 0.5 + i * 0.7) * dt * 0.4;
        if (arr[i + 1] < player.y - 3) arr[i + 1] = player.y + 12;
        if (Math.abs(arr[i] - player.x) > 48) arr[i] = player.x + (Math.random() - 0.5) * 80;
        if (Math.abs(arr[i + 2] - player.z) > 48) arr[i + 2] = player.z + (Math.random() - 0.5) * 80;
      }
      motes.geometry.attributes.position.needsUpdate = true;
    }

    // Animasi + kedekatan POI.
    let nearest: Poi | null = null;
    let nearestDist = Infinity;
    for (const poi of pois) {
      poi.crystal.rotation.y = t * 1.4;
      poi.crystal.position.y = 3.85 + Math.sin(t * 1.8 + poi.x) * 0.12;
      const pulse = 0.55 + 0.3 * Math.sin(t * 2.2 + poi.z);
      poi.ring.material.opacity = poi.found ? pulse * 0.55 : pulse;
      const d = Math.hypot(player.x - poi.x, player.z - poi.z);
      if (d < nearestDist) {
        nearestDist = d;
        nearest = poi;
      }
    }
    if (nearest && nearestDist < 6) {
      if (!nearest.found) {
        nearest.found = true;
        foundCount++;
        discoveredEl.innerHTML = `Discovered <b>${foundCount}/5</b>`;
      }
      if (panelPoi !== nearest) {
        panelPoi = nearest;
        $("panel-kicker").textContent = `DISCOVERY ${foundCount}/5`;
        $("panel-title").textContent = nearest.title;
        $("panel-body").textContent = nearest.body;
        panel.classList.add("show");
      }
    } else if (panelPoi) {
      panelPoi = null;
      panel.classList.remove("show");
    }

    const curTile = tileAt(player.x, player.z);
    frameNo++;
    for (let ti = 0; ti < tiles.length; ti++) {
      const tile = tiles[ti];
      // Culling + update bergilir: tile tempat pemain berdiri update tiap
      // frame, tetangga tiap 2 frame, yang jauh tiap 6 frame (staggered).
      // Update biome itu mahal (shadow/LOD/wind), draw-nya sendiri ter-cull GPU.
      const dx = Math.max(0, Math.abs(player.x - tile.ox) - side / 2);
      const dz = Math.max(0, Math.abs(player.z - tile.oz) - side / 2);
      const rectDist = Math.hypot(dx, dz);
      tile.biome.object.visible = rectDist < 260;
      if (!tile.biome.object.visible) continue;
      const cadence = tile === curTile ? 1 : 4;
      if (cadence > 1 && (frameNo + ti) % cadence !== 0) continue;
      // biome.update membaca posisi kamera sebagai koordinat lokal tile.
      camera.position.x -= tile.ox;
      camera.position.y -= tile.yOff;
      camera.position.z -= tile.oz;
      camera.updateMatrixWorld();
      tile.biome.update(renderer, camera, t);
      camera.position.x += tile.ox;
      camera.position.y += tile.yOff;
      camera.position.z += tile.oz;
      camera.updateMatrixWorld();
    }
    // HUD + picker mengikuti biome tempat pemain berdiri.
    if (curTile.id !== lastTileId) {
      if (tiered) {
        for (const tile of tiles) {
          tile.biome.setDetail(tierDetail(tile === curTile ? "ultra" : "fast"));
          tile.biome.horizon.object.visible = false; // setDetail menyalakannya lagi
        }
      }
      lastTileId = curTile.id;
      $("biome-name").textContent =
        `${curTile.biome.recipe.title} — ${curTile.biome.recipe.subtitle}` +
        (combined ? " · map gabungan 6 biome" : "");
      for (const [id, btn] of pickerBtns) btn.className = id === curTile.id ? "active" : "";
    }

    // Monolit ikut arah + warna matahari biome yang sebenarnya, bukan lampu tetap.
    const env = curTile.biome.trees.environment;
    primary.biome.sky.update(
      env.sun, env.sunTint, env.shadeTint, t * 0.004, t * 0.002, cloud, camera.position,
    );
    sun.position.set(
      player.x + env.sun.x * 90,
      player.y + Math.max(12, env.sun.y * 90),
      player.z + env.sun.z * 90,
    );
    sun.target.position.set(player.x, player.y, player.z);
    sun.target.updateMatrixWorld();
    sun.color.setRGB(env.sunTint.x, env.sunTint.y, env.sunTint.z);
    sun.intensity = 2.6;

    if (postOn) {
      post.update({
        sun: env.sun,
        sunTint: env.sunTint,
        sunElevDeg: curTile.biome.stats.sunElevationDeg,
        shelterAtCam: sampleCanopyCpu(
          curTile.biome.canopy.fields, player.x - curTile.ox, player.z - curTile.oz,
        ).shelter,
        snow: curTile.biome.stats.snow,
        dt,
      });
      post.render();
    } else {
      renderer.toneMapping = THREE.NoToneMapping;
      renderer.render(scene, camera);
    }

    frames++;
    if (now - lastReport > 500) {
      const fps = (frames * 1000) / (now - lastReport);
      frames = 0;
      lastReport = now;
      if (adaptiveScale && now > 6000) {
        if (fps < 32 && scale > 0.85) { scale = Math.max(0.85, scale * 0.92); applyScale(); }
        else if (fps > 55 && scale < 1.15) { scale = Math.min(1.15, scale * 1.08); applyScale(); }
      }
      statusEl.textContent =
        `${stats.treeCount} pohon · ${stats.rockCount} batu · ${stats.floraCount} tanaman · ` +
        `${photosNote} · ${tiered ? "HD adaptif" : qualityMode} ${scale.toFixed(2)}x · ${fps.toFixed(0)} fps`;
    }
  });

  addEventListener("pagehide", () => {
    renderer.setAnimationLoop(null);
    post.dispose();
    for (const tile of tiles) tile.biome.dispose();
    renderer.dispose();
  });
}

void main().catch((err: unknown) => {
  const msg = err instanceof Error ? err.message : String(err);
  loadingText.textContent = `Gagal memuat dunia: ${msg}`;
  $("loading-spinner").style.display = "none";
  statusEl.textContent = `Gagal: ${msg}`;
  throw err;
});
