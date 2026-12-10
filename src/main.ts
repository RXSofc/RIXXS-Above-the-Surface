// RIXXS — Above the Surface
// Open world darat realistis: ekosistem prosedural dari webgpu-biome (Three.js WebGPU,
// look "real" berbasis foto), dijelajahi jalan kaki orang pertama, dengan 5 titik
// discovery portofolio. Pasangan darat dari RIXXS — Beneath the Surface (bawah laut).
//
// Query: ?biome=woodlandMeadow|danishCoastalHeath|montaneValley|mediterraneanKarst|
//        borealTaiga|palmLagoon  ?side=120..320  ?hour=6..20  ?day=1..365

import * as THREE from "three/webgpu";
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
const side = num("side", 240, 120, 320);
// Siang-sore: cukup miring buat bayangan + modelling, tapi matahari masih tinggi
// supaya langit tetap biru cerah (16.2 kemarin langitnya mendung gelap).
const hour = num("hour", 15.4, 6, 20);
const cloud = num("cloud", 0.07, 0, 1); // ?cloud=0..1; kecil = langit cerah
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

// --- Pemilih biome: reload halaman (rebuild in-place berisiko bocor GPU) ---
const picker = $("biome-picker");
for (const b of BIOMES) {
  const btn = document.createElement("button");
  btn.textContent = b.label;
  btn.className = b.id === recipe ? "active" : "";
  btn.addEventListener("click", () => {
    if (b.id === recipe) return;
    const next = new URLSearchParams(location.search);
    next.set("biome", b.id);
    location.search = next.toString();
  });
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
  { id: "about", title: "About", bearingDeg: -18, distance: 34,
    body: "Halo, gue Ariiq. Ini versi darat dari dunia RIXXS — placeholder, isi aslinya menyusul." },
  { id: "projects", title: "Projects", bearingDeg: 38, distance: 52,
    body: "Proyek-proyek pilihan akan berdiri di sini. Placeholder dulu, monolitnya yang penting." },
  { id: "skills", title: "Skills", bearingDeg: 105, distance: 44,
    body: "Keahlian & tools andalan. Nanti diisi daftar aslinya." },
  { id: "interests", title: "Interests", bearingDeg: -95, distance: 48,
    body: "Hal-hal yang gue suka di luar kode. Placeholder singkat." },
  { id: "contact", title: "Contact", bearingDeg: 168, distance: 62,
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
  const coarse = matchMedia("(pointer: coarse)").matches;
  const qualityMode = quality ?? (coarse ? "balanced" : "ultra");
  // Supersampling: desktop ultra render 1.25x di atas DPR (cap 2.5) buat tepi
  // daun/batu yang bersih; HP tetap cap 1.5 biar fps aman. ?scale= menimpa.
  const scale = num("scale", coarse ? 1 : qualityMode === "ultra" ? 1.25 : 1, 0.5, 2);
  renderer.setPixelRatio(Math.min(devicePixelRatio * scale, coarse ? 1.5 : 2.5));
  renderer.setSize(innerWidth, innerHeight, false);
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
    godRays: 0.55,
  };
  const biome = createBiome({
    recipe,
    side,
    look: "real",
    detail: resolveBiomeDetail(biomeDetailForPreset(qualityMode), {
      post: postDetail,
      grass: { leafShadows: true },
    }),
    climate: {
      hour,
      day,
      cloudCover: cloud, // 0.28 kemarin = overcast slate menutupi langit
    },
  });
  // Langit cerah: turbidity/haze resep JANGAN didorong (itu yang bikin mendung),
  // Rayleigh + intensitas matahari dinaikkan supaya biru langitnya hidup lagi
  // setelah tone mapping, aerial perspective sedikit saja buat lapisan jarak.
  const atmo = biome.climate.atmosphere;
  atmo.rayleigh = Math.min(2, atmo.rayleigh * 1.3);
  atmo.aerialStrength = Math.min(1.4, atmo.aerialStrength * 1.05);
  atmo.sunIntensity = Math.min(2, atmo.sunIntensity * 1.35);
  scene.add(biome.object);

  // HDR post pipeline resmi library (yang dipakai lab-nya): GTAO, contact shadow,
  // god rays, auto-exposure adaptasi mata, bloom selektif, tone mapping Neutral.
  const post = createBiomePostPipeline(renderer, scene, camera, postDetail);
  $("biome-name").textContent = `${biome.recipe.title} — ${biome.recipe.subtitle}`;

  const groundAt = (x: number, z: number) => biome.substrate.sampleCpu(x, z);

  // Spawn di titik vista resep, tapi setinggi mata manusia.
  const [spawnX, spawnZ, , spawnYaw, spawnPitch] = biome.recipe.vista;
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
  const bound = side / 2 - 6;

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
    // Cari tanah yang layak di sekitar target: landai, tidak terlalu basah (hindari air).
    let best = { x: spawnX, z: spawnZ, score: Infinity };
    for (let ring = 0; ring < 6; ring++) {
      for (let step = 0; step < 12; step++) {
        const ang = ((def.bearingDeg + step * 15 * (step % 2 ? 1 : -1)) * Math.PI) / 180;
        const dist = def.distance + ring * 7 * (ring % 2 ? 1 : -1);
        // bearing 0 = arah pandang awal spawn
        const dirX = -Math.sin(spawnYaw + ang);
        const dirZ = -Math.cos(spawnYaw + ang);
        const x = THREE.MathUtils.clamp(spawnX + dirX * dist, -bound + 4, bound - 4);
        const z = THREE.MathUtils.clamp(spawnZ + dirZ * dist, -bound + 4, bound - 4);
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

    const monolith = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.55, 3.4, 7), stoneMat);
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
  const readyTimeout = new Promise<boolean>((r) => setTimeout(() => r(false), 25000));
  void Promise.race([biome.ready, readyTimeout]).then((ok) => {
    photosNote = ok ? "foto termuat" : "look prosedural";
    loadingEl.classList.add("hide");
  });

  const stats = biome.stats;
  let frames = 0;
  let lastReport = performance.now();
  let lastNow = performance.now();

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
    const speed = sprint ? 11 : 5.5;
    const sinY = Math.sin(player.yaw);
    const cosY = Math.cos(player.yaw);
    const targetVx = (-sinY * fwd + cosY * strafe) * speed;
    const targetVz = (-cosY * fwd - sinY * strafe) * speed;
    const blend = 1 - Math.exp(-dt * 8);
    player.vx += (targetVx - player.vx) * blend;
    player.vz += (targetVz - player.vz) * blend;
    player.x = THREE.MathUtils.clamp(player.x + player.vx * dt, -bound, bound);
    player.z = THREE.MathUtils.clamp(player.z + player.vz * dt, -bound, bound);

    // Ikuti tanah dengan smoothing + head-bob sangat halus.
    const groundY = groundAt(player.x, player.z).height + EYE;
    player.y += (groundY - player.y) * (1 - Math.exp(-dt * 10));
    const planarSpeed = Math.hypot(player.vx, player.vz);
    player.bobPhase += planarSpeed * dt * 1.55;
    const bob = Math.sin(player.bobPhase * 2) * 0.028 * Math.min(1, planarSpeed / 5);

    camera.position.set(player.x, player.y + bob, player.z);
    camera.rotation.set(player.pitch, player.yaw, 0);
    camera.updateMatrixWorld();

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

    biome.update(renderer, camera, t);

    // Monolit ikut arah + warna matahari biome yang sebenarnya, bukan lampu tetap.
    const env = biome.trees.environment;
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
        sunElevDeg: biome.stats.sunElevationDeg,
        shelterAtCam: sampleCanopyCpu(biome.canopy.fields, player.x, player.z).shelter,
        snow: biome.stats.snow,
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
      statusEl.textContent =
        `${stats.treeCount} pohon · ${stats.rockCount} batu · ${stats.floraCount} tanaman · ` +
        `${photosNote} · ${qualityMode} ${scale}x · ${fps.toFixed(0)} fps`;
    }
  });

  addEventListener("pagehide", () => {
    renderer.setAnimationLoop(null);
    post.dispose();
    biome.dispose();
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
