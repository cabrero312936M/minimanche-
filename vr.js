// Minimanche — cockpit 3D pour Meta Quest 3 (WebXR + Three.js).
//
// Le pilote est assis en place droite (copilote) : sur un Airbus, le minimanche du copilote est à droite
// et les manettes de poussée à sa gauche, exactement comme les manettes du Quest.
//
// Principe : on réutilise TOUT le simulateur de index.html (modèle de vol, leçons, écrans dessinés en canvas).
// Ce module ajoute :
//   - un monde extérieur (ciel, sol, piste 09 avec marquages, PAPI, aéroport, nuages, collines) ;
//   - un poste de pilotage 3D qui se déplace avec l'avion (position x/y/h, cap ψ, assiette θ, inclinaison φ) ;
//   - les écrans existants (PFD, ND, ECAM, vue latérale des forces) en textures sur la planche de bord ;
//   - un minimanche et des manettes de poussée 3D qui bougent avec les commandes ;
//   - la lecture des manettes du Quest, les vibrations et un bruit de réacteur.
// Les variables et fonctions du simulateur (S, paused, stickDrag, setGear…) sont globales dans index.html.
//
// Aperçu sur ordinateur (sans casque) : ajouter #vr-apercu à l'adresse (pilotage au clavier, Échap pour sortir).
import * as THREE from "three";

const $ = id => document.getElementById(id);
const D2R = Math.PI / 180;
const clampv = (v, a, b) => Math.max(a, Math.min(b, v));

/* ================================================================ rendu */
const canvas = document.createElement("canvas"); canvas.id = "xrCanvas"; document.body.appendChild(canvas);
const renderer = new THREE.WebGLRenderer({canvas, antialias:true, logarithmicDepthBuffer:false});
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.xr.enabled = true;
renderer.xr.setReferenceSpaceType("local-floor");
renderer.xr.setFoveation?.(1);

const scene = new THREE.Scene();
const HORIZON = new THREE.Color(0xc9dbea), ZENITH = new THREE.Color(0x3f78b5);
scene.background = HORIZON;
scene.fog = new THREE.Fog(HORIZON, 4000, 22000);
const camera = new THREE.PerspectiveCamera(72, 1, 0.02, 40000);
scene.add(new THREE.HemisphereLight(0xdfeaf5, 0x6b7a4f, 1.1));
const sunLight = new THREE.DirectionalLight(0xfff2dc, 1.6); sunLight.position.set(-0.4, 1, 0.5).multiplyScalar(1000); scene.add(sunLight);
const maxAniso = renderer.capabilities.getMaxAnisotropy();

/* ================================================================ monde extérieur */
// Repère : x = est (comme le simulateur), y = altitude, z = −nord. Piste 09 de x = 0 à 3 000 m, axe y = 0.
const RW = 3000, RWW = 45, AIMX = 300;

// Ciel : grande sphère dégradée (vertex colors), sans brouillard
(() => {
  const g = new THREE.SphereGeometry(30000, 32, 16), col = [], p = g.attributes.position, c = new THREE.Color();
  for (let i = 0; i < p.count; i++){ const t = clampv(p.getY(i) / 30000, 0, 1); c.copy(HORIZON).lerp(ZENITH, Math.pow(t, 0.55)); col.push(c.r, c.g, c.b); }
  g.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
  const sky = new THREE.Mesh(g, new THREE.MeshBasicMaterial({vertexColors:true, side:THREE.BackSide, fog:false, depthWrite:false}));
  sky.renderOrder = -1; sky.userData.follow = true; scene.add(sky); sky.name = "sky";
})();

function canvasTex(w, h, draw, repeat){
  const c = document.createElement("canvas"); c.width = w; c.height = h; draw(c.getContext("2d"), w, h);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = maxAniso;
  if (repeat){ t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(repeat, repeat); }
  return t;
}
// Sol : damier de champs (motif répété), plus une couche « grands aplats » pour casser la répétition
const fieldsTex = canvasTex(1024, 1024, (g, w, h) => {
  const cols = ["#6f8f45","#7f9a4e","#8aa35a","#a3a560","#6b8a40","#93a866","#b9b073","#5f7f3d"];
  let s = 7; const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
  for (let y = 0; y < h; y += 128) for (let x = 0; x < w; x += 128){
    const sub = rnd() < .5;
    if (sub){ g.fillStyle = cols[(rnd() * cols.length) | 0]; g.fillRect(x, y, 128, 64); g.fillStyle = cols[(rnd() * cols.length) | 0]; g.fillRect(x, y + 64, 128, 64); }
    else { g.fillStyle = cols[(rnd() * cols.length) | 0]; g.fillRect(x, y, 128, 128); }
    g.fillStyle = "rgba(0,0,0,.05)"; for (let k = 0; k < 6; k++) g.fillRect(x, y + rnd() * 128, 128, 2);   // sillons
  }
  g.strokeStyle = "#4e6b33"; g.lineWidth = 4; for (let i = 0; i <= w; i += 128){ g.beginPath(); g.moveTo(i, 0); g.lineTo(i, h); g.moveTo(0, i); g.lineTo(w, i); g.stroke(); }  // haies
}, 1);
fieldsTex.repeat.set(60, 60);
const ground = new THREE.Mesh(new THREE.PlaneGeometry(80000, 80000), new THREE.MeshLambertMaterial({map:fieldsTex}));
ground.rotation.x = -Math.PI / 2; ground.position.set(1500, 0, 0); scene.add(ground);

// Aérodrome : herbe autour de la piste, piste avec marquages, bas-côtés, taxiway, parking, hangars, tour
// couches au sol : décalage de profondeur (polygonOffset) pour éviter le scintillement entre surfaces superposées
const layer = (mat, k) => Object.assign(mat, {polygonOffset:true, polygonOffsetFactor:-k, polygonOffsetUnits:-k * 4});
const grass = new THREE.Mesh(new THREE.PlaneGeometry(4200, 600), layer(new THREE.MeshLambertMaterial({color:0x6e9446}), 1));
grass.rotation.x = -Math.PI / 2; grass.position.set(1500, 0.05, 120); scene.add(grass);
const rwTex = canvasTex(4096, 64, (g, w, h) => {
  const m = w / RW;                                    // pixels par mètre (le long de la piste)
  g.fillStyle = "#3b3e42"; g.fillRect(0, 0, w, h);
  g.fillStyle = "#f2f2f2";
  const bars = (x0) => { for (let i = 0; i < 8; i++){ g.fillRect(x0, 6 + i * 3.6, 30 * m, 2.2); g.fillRect(x0, h - 8.2 - i * 3.6, 30 * m, 2.2); } };
  bars(6 * m); bars(w - 36 * m);                       // seuils (barres)
  g.font = "bold 40px sans-serif"; g.save(); g.translate(60 * m, h / 2); g.rotate(Math.PI / 2); g.textAlign = "center"; g.fillText("09", 0, 14); g.restore();
  g.save(); g.translate(w - 60 * m, h / 2); g.rotate(-Math.PI / 2); g.textAlign = "center"; g.fillText("27", 0, 14); g.restore();
  for (let x = 100; x < RW - 100; x += 50) g.fillRect(x * m, h / 2 - 1, 30 * m, 2);      // axe
  g.fillRect((AIMX - 20) * m, 10, 45 * m, 8); g.fillRect((AIMX - 20) * m, h - 18, 45 * m, 8);   // zone de visée
  g.fillRect((RW - AIMX - 25) * m, 10, 45 * m, 8); g.fillRect((RW - AIMX - 25) * m, h - 18, 45 * m, 8);
  for (const tz of [150, 450, 600]){ g.fillRect(tz * m, 14, 22 * m, 4); g.fillRect(tz * m, h - 18, 22 * m, 4); }
  g.fillRect(0, 1, w, 1.5); g.fillRect(0, h - 2.5, w, 1.5);                              // bords
});
const runway = new THREE.Mesh(new THREE.PlaneGeometry(RW, RWW), layer(new THREE.MeshLambertMaterial({map:rwTex}), 4));
runway.rotation.x = -Math.PI / 2; runway.position.set(RW / 2, 0.12, 0); scene.add(runway);
const shoulders = new THREE.Mesh(new THREE.PlaneGeometry(RW + 120, RWW + 16), layer(new THREE.MeshLambertMaterial({color:0x8e8a7c}), 2));
shoulders.rotation.x = -Math.PI / 2; shoulders.position.set(RW / 2, 0.1, 0); scene.add(shoulders);
const asphalt = layer(new THREE.MeshLambertMaterial({color:0x55585c}), 3);
const taxi = new THREE.Mesh(new THREE.PlaneGeometry(RW - 200, 23), asphalt); taxi.rotation.x = -Math.PI / 2; taxi.position.set(RW / 2, 0.11, 180); scene.add(taxi);
const apron = new THREE.Mesh(new THREE.PlaneGeometry(700, 180), asphalt); apron.rotation.x = -Math.PI / 2; apron.position.set(1500, 0.11, 300); scene.add(apron);
for (let k = 0; k < 4; k++){
  const hg = new THREE.Mesh(new THREE.BoxGeometry(90, 22, 70), new THREE.MeshLambertMaterial({color:k % 2 ? 0xb7bcc2 : 0xd4d0c6}));
  hg.position.set(1250 + k * 120, 11, 440); scene.add(hg);
}
const tower = new THREE.Group(); tower.position.set(1950, 0, 380); scene.add(tower);
const shaft = new THREE.Mesh(new THREE.CylinderGeometry(5, 7, 36, 12), new THREE.MeshLambertMaterial({color:0xe8e4da})); shaft.position.y = 18; tower.add(shaft);
const cab = new THREE.Mesh(new THREE.CylinderGeometry(10, 8, 7, 12), new THREE.MeshLambertMaterial({color:0x2f5f7f})); cab.position.y = 39; tower.add(cab);

// PAPI : 4 feux à gauche de la piste (côté nord) au point de visée ; couleur selon l'angle vu depuis les yeux
const papi = [0, 1, 2, 3].map(i => {
  const m = new THREE.Mesh(new THREE.BoxGeometry(2.2, 1.2, 1.2), new THREE.MeshBasicMaterial({color:0xffffff, fog:false}));
  m.position.set(AIMX, 0.8, -(RWW / 2 + 15 + i * 9)); scene.add(m); return m;
});
const papiHalo = papi.map(m => { const s = new THREE.Sprite(new THREE.SpriteMaterial({color:0xffffff, transparent:true, opacity:.55, depthWrite:false, fog:false}));
  s.scale.set(9, 9, 1); s.position.copy(m.position); scene.add(s); return s; });
// Feux d'approche simples (barrettes) avant le seuil
for (let d = 60; d <= 900; d += 60){
  const b = new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.6, d % 300 === 0 ? 30 : 8), new THREE.MeshBasicMaterial({color:0xfff4d6}));
  b.position.set(-d, 0.5, 0); scene.add(b);
}

// Collines lointaines et nuages (sprites)
const hillMat = new THREE.MeshLambertMaterial({color:0x6f7f62});
for (let i = 0; i < 28; i++){
  const a = i / 28 * Math.PI * 2 + (i % 3) * 0.07, r = 13000 + (i * 977) % 5000, hgt = 220 + (i * 131) % 480;
  const hill = new THREE.Mesh(new THREE.ConeGeometry(1600 + (i * 211) % 1400, hgt, 9), hillMat);
  hill.position.set(1500 + Math.cos(a) * r, hgt / 2 - 5, Math.sin(a) * r); scene.add(hill);
}
const cloudTex = canvasTex(256, 256, (g, w, h) => {
  for (let k = 0; k < 14; k++){
    const x = 50 + Math.random() * 156, y = 90 + Math.random() * 80, r = 30 + Math.random() * 45;
    const gr = g.createRadialGradient(x, y, 0, x, y, r); gr.addColorStop(0, "rgba(255,255,255,.95)"); gr.addColorStop(1, "rgba(255,255,255,0)");
    g.fillStyle = gr; g.beginPath(); g.arc(x, y, r, 0, 7); g.fill();
  }
});
for (let i = 0; i < 46; i++){
  const s = new THREE.Sprite(new THREE.SpriteMaterial({map:cloudTex, transparent:true, opacity:.9, depthWrite:false}));
  const a = Math.random() * Math.PI * 2, r = 2500 + Math.random() * 16000, sz = 500 + Math.random() * 900;
  s.position.set(1500 + Math.cos(a) * r, 900 + Math.random() * 900, Math.sin(a) * r); s.scale.set(sz * 1.6, sz, 1); scene.add(s);
}

/* ================================================================ avion = groupe mobile ; poste de pilotage dedans */
// ac : origine au point de référence du simulateur (roues au sol quand h = 0).
// eye : yeux du copilote dans le repère avion (x droite, y haut, −z avant).
const ac = new THREE.Group(); ac.rotation.order = "YXZ"; scene.add(ac);
const EYE = new THREE.Vector3(0.55, 3.6, -17);
const cabin = new THREE.Group(); cabin.position.copy(EYE); ac.add(cabin);    // tout le poste est décrit depuis les yeux
// rig : porte la caméra et les manettes ; recalé pour que la tête réelle tombe sur EYE
const rig = new THREE.Group(); cabin.add(rig); rig.add(camera);

const M = (color, rough = .85) => new THREE.MeshStandardMaterial({color, roughness:rough, metalness:0});
const box = (w, h, d, mat, x, y, z, rx = 0, ry = 0, rz = 0) => { const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat); m.position.set(x, y, z); m.rotation.set(rx, ry, rz); cabin.add(m); return m; };
const matPanel = M(0x2b3138), matDark = M(0x1a1e22), matWall = M(0x8a9097), matFloor = M(0x3b4046), matSeat = M(0x30353b), matFrame = M(0x5d646c);
const CX = -0.55;                                      // axe de l'avion (à gauche des yeux du copilote)
// plancher, plafond, parois latérales
box(2.4, 0.04, 2.6, matFloor, CX, -1.18, 0.2);
box(2.6, 0.06, 1.8, matWall, CX, 0.62, 0.35);
box(0.06, 1.2, 1.6, matWall, 0.82, -0.55, 0.15);       // paroi droite (sous la vitre)
box(0.06, 1.2, 1.6, matWall, -1.92, -0.55, 0.15);      // paroi gauche
// pare-brise : montants fins (vitres = ouvertures). Le copilote a le montant central à ~35° à gauche, le latéral à ~50° à droite.
box(0.05, 0.85, 0.05, matFrame, CX, 0.1, -0.86, -0.42);            // montant central
box(0.05, 0.85, 0.05, matFrame, 0.72, 0.1, -0.6, -0.42, -0.75);    // montant droit
box(0.05, 0.85, 0.05, matFrame, -1.82, 0.1, -0.6, -0.42, 0.75);    // montant gauche
box(2.6, 0.06, 0.3, matFrame, CX, 0.5, -0.6, -0.35);               // traverse haute
box(0.05, 0.45, 0.9, matFrame, 0.8, 0.15, -0.05, 0, 0, 0.12);      // cadre vitre latérale droite
box(0.05, 0.45, 0.9, matFrame, -1.9, 0.15, -0.05, 0, 0, -0.12);
// casquette (glareshield) + FCU
box(2.2, 0.06, 0.34, matDark, CX, -0.22, -0.8);
box(0.9, 0.06, 0.06, M(0x41474e), CX, -0.2, -0.63);
// planche de bord
const panelTilt = -0.3;
box(2.2, 0.42, 0.05, matPanel, CX, -0.47, -0.84, panelTilt);
// pylône central (pedestal) et console droite
box(0.46, 0.22, 0.9, matPanel, CX, -0.7, -0.25);
box(0.46, 0.4, 0.9, matPanel, CX, -0.92, -0.25);
box(0.34, 0.1, 0.6, matPanel, 0.42, -0.62, -0.15);
// sièges
const seat = x => { box(0.5, 0.12, 0.5, matSeat, x, -0.78, 0.12); box(0.5, 0.75, 0.1, matSeat, x, -0.4, 0.42, 0.12); };
seat(0); seat(CX * 2);

// Écrans : les canvas du simulateur en textures
function screen(canvasEl, widthM, x, y, z, rx = panelTilt, ry = 0){
  const tex = new THREE.CanvasTexture(canvasEl);
  tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = maxAniso; tex.minFilter = THREE.LinearFilter; tex.generateMipmaps = false;
  const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({map:tex, toneMapped:false, fog:false}));
  m.position.set(x, y, z); m.rotation.set(rx, ry, 0, "YXZ");
  m.userData = {tex, canvasEl, widthM}; cabin.add(m); return m;
}
function fitScreen(m){ const c = m.userData.canvasEl, w = m.userData.widthM; m.scale.set(w, w * (c.height || 1) / (c.width || 1), 1); }
// Place droite (copilote) : PFD à l'extérieur (droite), ND à l'intérieur ; ECAM au centre ; à la place du ND
// commandant, la vue latérale des forces (l'outil pédagogique de Minimanche).
const scrPFD  = screen($("pfd"),  0.36,  0.21, -0.43, -0.812, panelTilt, -0.08);
const scrND   = screen($("nd"),   0.31, -0.17, -0.43, -0.815);
const scrEWD  = screen($("ewd"),  0.3,  CX - 0.0, -0.43, -0.815);
const scrView = screen($("view"), 0.56, -1.08, -0.43, -0.815, panelTilt, 0.12);
const screens = [scrPFD, scrView, scrND, scrEWD];

/* ---------- minimanche et manettes de poussée 3D (animés par les commandes) */
const stickPivot = new THREE.Group(); stickPivot.position.set(0.42, -0.56, -0.25); cabin.add(stickPivot);
const stickMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.024, 0.13, 14), M(0x24282d, .5)); stickMesh.position.y = 0.065; stickPivot.add(stickMesh);
const stickTop = new THREE.Mesh(new THREE.SphereGeometry(0.026, 14, 10), M(0x24282d, .5)); stickTop.position.y = 0.135; stickPivot.add(stickTop);
const stickBtn = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, 0.006, 10), M(0xc92a2a, .4)); stickBtn.position.set(0, 0.16, -0.012); stickPivot.add(stickBtn);
const levers = [-0.08, 0.08].map(dx => {
  const p = new THREE.Group(); p.position.set(CX + dx, -0.59, -0.22); cabin.add(p);
  const arm = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.16, 0.02), M(0x9aa2aa, .4)); arm.position.y = 0.08; p.add(arm);
  const knob = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.035, 0.04), M(0xd7dde3, .4)); knob.position.y = 0.165; p.add(knob);
  return p;
});
// repères de crans sur le pylône
[0, 0.6, 0.8, 1].forEach(v => box(0.24, 0.004, 0.006, M(0xffffff, .4), CX, -0.588, -0.22 - Math.sin((v * 70 - 35) * D2R) * 0.16));
const gearHandle = box(0.03, 0.05, 0.03, M(0xd7dde3, .4), CX + 0.3, -0.33, -0.83);

/* ---------- panneau leçon (canvas dessiné ici, cliquable au rayon) */
const LP = document.createElement("canvas"); LP.width = 900; LP.height = 1100;
const lpTex = new THREE.CanvasTexture(LP); lpTex.colorSpace = THREE.SRGBColorSpace;
const lesson = new THREE.Mesh(new THREE.PlaneGeometry(0.42, 0.42 * 1100 / 900), new THREE.MeshBasicMaterial({map:lpTex, toneMapped:false, transparent:true, fog:false}));
lesson.position.set(0.5, -0.12, -0.42); lesson.rotation.set(-0.15, -0.95, 0, "YXZ"); cabin.add(lesson);
const BTN = [
  {id:"prev",  x:30,  y:990, w:190, h:80, t:"◀ Leçon"},
  {id:"reset", x:240, y:990, w:200, h:80, t:"Recommencer"},
  {id:"pause", x:460, y:990, w:190, h:80, t:"Pause"},
  {id:"next",  x:670, y:990, w:200, h:80, t:"Leçon ▶"},
];
let hoverBtn = null;
function wrap(g, text, x, y, maxW, lh, maxLines = 99){
  const words = String(text).replace(/\s+/g, " ").trim().split(" "); let line = "", n = 0;
  for (const w of words){
    const t = line ? line + " " + w : w;
    if (g.measureText(t).width > maxW && line){ g.fillText(line, x, y); y += lh; line = w; if (++n >= maxLines - 1){ line += " …"; break; } }
    else line = t;
  }
  if (line){ g.fillText(line, x, y); y += lh; }
  return y;
}
let lpKey = "";
function drawLesson(){
  const goals = [...document.querySelectorAll("#lsGoals li")].map(li => [li.className, li.textContent.trim()]);
  const coachEl = $("coach"), crashed = S.crashed;
  const key = [cur, LS.goal, LS.done, coachEl.textContent, paused, crashed, hoverBtn, goals.map(g => g[0]).join()].join("|");
  if (key === lpKey) return; lpKey = key;
  const g = LP.getContext("2d");
  g.clearRect(0, 0, LP.width, LP.height);
  g.fillStyle = "rgba(21,30,38,.95)"; g.beginPath(); g.roundRect(0, 0, LP.width, LP.height, 36); g.fill();
  g.fillStyle = "#ff8a3d"; g.font = "600 30px system-ui,sans-serif"; g.fillText($("lsEyebrow").textContent.toUpperCase(), 40, 66);
  g.fillStyle = "#e3eaf0"; g.font = "700 54px system-ui,sans-serif"; let y = wrap(g, $("lsTitle").textContent, 40, 130, 820, 60, 2);
  if (crashed){
    g.fillStyle = "#ff6b6b"; g.font = "700 46px system-ui,sans-serif"; y = wrap(g, $("ovTitle").textContent, 40, y + 30, 820, 54);
    g.fillStyle = "#e3eaf0"; g.font = "32px system-ui,sans-serif"; y = wrap(g, $("ovText").textContent, 40, y + 6, 820, 42, 6);
  } else if (LS.done && $("lsOutro").textContent.trim()){
    g.fillStyle = "#5fd17a"; g.font = "700 40px system-ui,sans-serif"; y = wrap(g, "Leçon réussie !", 40, y + 24, 820, 50);
    g.fillStyle = "#e3eaf0"; g.font = "30px system-ui,sans-serif"; y = wrap(g, $("lsOutro").textContent, 40, y + 4, 820, 40, 8);
  } else {
    g.fillStyle = "#c3ced8"; g.font = "29px system-ui,sans-serif"; y = wrap(g, $("lsIntro").textContent, 40, y + 18, 820, 39, 8);
  }
  y += 14;
  goals.forEach(([cls, t], i) => {
    if (y > 880) return;
    const ok = cls.includes("ok"), now = cls.includes("cur");
    g.fillStyle = ok ? "#5fd17a" : now ? "#ff8a3d" : "#53636f";
    g.beginPath(); g.arc(58, y - 10, 17, 0, 7); g.fill();
    g.fillStyle = "#151e26"; g.font = "700 22px system-ui,sans-serif"; g.textAlign = "center"; g.fillText(ok ? "✓" : String(i + 1), 58, y - 2); g.textAlign = "left";
    g.fillStyle = now ? "#ffffff" : ok ? "#c3ced8" : "#8d9ead"; g.font = (now ? "600 " : "") + "29px system-ui,sans-serif";
    y = wrap(g, t, 92, y, 770, 37, 3) + 10;
  });
  const msg = coachEl.textContent.trim();
  if (msg){
    const col = coachEl.className.includes("good") ? "#5fd17a" : coachEl.className.includes("bad") ? "#ff6b6b" : coachEl.className.includes("warn") ? "#f6c343" : "#e3eaf0";
    g.fillStyle = "rgba(255,255,255,.08)"; g.fillRect(30, 900, 840, 76);
    g.fillStyle = col; g.font = "600 28px system-ui,sans-serif"; wrap(g, msg, 46, 946, 810, 34, 2);
  }
  BTN.forEach(b => {
    const label = b.id === "pause" ? (paused ? "Reprendre" : "Pause") : b.t;
    g.fillStyle = b.id === hoverBtn ? "#ff8a3d" : (b.id === "reset" && crashed) ? "#c92a2a" : "#26333f";
    g.beginPath(); g.roundRect(b.x, b.y, b.w, b.h, 18); g.fill();
    g.fillStyle = b.id === hoverBtn ? "#1d0c02" : "#e3eaf0"; g.font = "600 30px system-ui,sans-serif"; g.textAlign = "center";
    g.fillText(label, b.x + b.w / 2, b.y + b.h / 2 + 11); g.textAlign = "left";
  });
  lpTex.needsUpdate = true;
}
function clickBtn(id){
  if (id === "prev") loadLesson(Math.max(0, cur - 1));
  if (id === "next") loadLesson(Math.min(LESSONS.length - 1, cur + 1));
  if (id === "reset") loadLesson(cur);
  if (id === "pause"){ paused = !paused; syncControls(); }
  lpKey = "";
}

/* ---------- aide-mémoire des manettes, posé sur le pylône */
const HELP = document.createElement("canvas"); HELP.width = 1000; HELP.height = 560;
(() => {
  const g = HELP.getContext("2d");
  g.fillStyle = "#151e26"; g.fillRect(0, 0, 1000, 560);
  g.font = "600 40px system-ui,sans-serif"; g.fillStyle = "#4dd4e6"; g.fillText("Manette DROITE = minimanche", 30, 60);
  g.font = "32px system-ui,sans-serif"; g.fillStyle = "#c3ced8";
  ["Joystick : tirer / pousser, incliner", "A train · B A/THR · gâchette freins", "Poignée + joystick : trim (loi directe)"].forEach((t, i) => g.fillText(t, 30, 110 + i * 44));
  g.font = "600 40px system-ui,sans-serif"; g.fillStyle = "#4dd4e6"; g.fillText("Manette GAUCHE = poussée", 30, 330);
  g.font = "32px system-ui,sans-serif"; g.fillStyle = "#c3ced8";
  ["Joystick ↑↓ : cran suivant / précédent", "X / Y : volets + / −  ·  ←→ : vitesse", "Poignée + joystick : poussée fine · clic : recentrer"].forEach((t, i) => g.fillText(t, 30, 380 + i * 44));
})();
const helpTex = new THREE.CanvasTexture(HELP); helpTex.colorSpace = THREE.SRGBColorSpace;
const help = new THREE.Mesh(new THREE.PlaneGeometry(0.4, 0.224), new THREE.MeshBasicMaterial({map:helpTex, toneMapped:false, fog:false}));
help.position.set(CX, -0.588, 0.08); help.rotation.x = -Math.PI / 2 + 0.25; cabin.add(help);

/* ================================================================ manettes du Quest */
const controllers = [0, 1].map(i => {
  const ctl = renderer.xr.getController(i), grip = renderer.xr.getControllerGrip(i);
  rig.add(ctl, grip);                                  // dans le rig : elles voyagent avec l'avion
  const ray = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, -1)]),
    new THREE.LineBasicMaterial({color:0xff8a3d, transparent:true, opacity:.8}));
  ray.visible = false; ctl.add(ray);
  const c = {ctl, grip, ray, hand:null, source:null, prev:{}};
  ctl.addEventListener("connected", e => { c.hand = e.data.handedness; c.source = e.data; grip.add(handModel()); });
  ctl.addEventListener("disconnected", () => { c.hand = null; c.source = null; grip.clear(); });
  ctl.addEventListener("selectstart", () => onTrigger(c, true));
  ctl.addEventListener("selectend", () => onTrigger(c, false));
  return c;
});
function handModel(){ const g = new THREE.Group(); const m = new THREE.Mesh(new THREE.SphereGeometry(0.03, 12, 8), M(0xd9b99b, .7)); m.scale.set(1, .7, 1.3); g.add(m); return g; }

const raycaster = new THREE.Raycaster(), _m = new THREE.Matrix4();
function hitLesson(origin, dir){
  raycaster.ray.origin.copy(origin); raycaster.ray.direction.copy(dir);
  const hit = raycaster.intersectObject(lesson, false)[0]; if (!hit) return null;
  const px = hit.uv.x * LP.width, py = (1 - hit.uv.y) * LP.height;
  return {dist:hit.distance, btn:(BTN.find(b => px >= b.x && px <= b.x + b.w && py >= b.y && py <= b.y + b.h) || {}).id || null};
}
function rayHit(c){
  _m.identity().extractRotation(c.ctl.matrixWorld);
  return hitLesson(new THREE.Vector3().setFromMatrixPosition(c.ctl.matrixWorld), new THREE.Vector3(0, 0, -1).applyMatrix4(_m));
}
function onTrigger(c, down){
  const h = rayHit(c);
  if (down && h){ if (h.btn){ clickBtn(h.btn); pulse(c, .4, 40); } return; }
  if (c.hand === "right") brakeHeld = down && !h;     // gâchette droite hors panneau = freins
}
function pulse(c, v, ms){ const a = c && c.source && c.source.gamepad && c.source.gamepad.hapticActuators && c.source.gamepad.hapticActuators[0]; if (a && a.pulse) a.pulse(v, ms); }
const byHand = h => controllers.find(c => c.hand === h);
const dz = v => Math.abs(v) < 0.12 ? 0 : Math.sign(v) * (Math.abs(v) - 0.12) / 0.88;
const DETENTS = [0, 0.6, 0.8, 1];
const detentIdx = v => DETENTS.reduce((k, d, i) => v >= d - 0.004 ? i : k, 0);
function edge(c, name, btn){ const on = !!(btn && btn.pressed), was = c.prev[name]; c.prev[name] = on; return on && !was; }
function flick(c, name, on, off){ if (on && !c.prev[name]){ c.prev[name] = true; return true; } if (off) c.prev[name] = false; return false; }

let lastT = 0;
function readControllers(t){
  const dt = lastT ? Math.min(0.1, (t - lastT) / 1000) : 0; lastT = t;
  hoverBtn = null;
  for (const c of controllers){
    if (!c.hand) continue;
    const h = rayHit(c); c.ray.visible = !!h; if (h){ c.ray.scale.z = h.dist; if (h.btn) hoverBtn = h.btn; }
  }
  const R = byHand("right"), L = byHand("left");
  if (R && R.source && R.source.gamepad){                       // --- minimanche
    const gp = R.source.gamepad, ax = gp.axes, b = gp.buttons;
    const x = dz(ax[2] || 0), y = dz(ax[3] || 0), squeeze = b[1] && b[1].pressed;
    stickDrag = true;
    if (squeeze && S.law === "direct"){ S.de = 0; S.da = x; S.trim = clampv(S.trim - y * 1.5 * D2R * dt, -6 * D2R, 18 * D2R); }
    else { S.de = y; S.da = x; }
    if (edge(R, "A", b[4])){ setGear(!S.gear); pulse(R, .5, 60); }
    if (edge(R, "B", b[5])){ toggleAthr(); pulse(R, .4, 40); }
    if (edge(R, "stick", b[3])) compensate();
    if (S.stallWarn && !paused && !S.crashed && Math.floor(t / 250) % 2) pulse(R, .7, 60);
    if (S.onGround && !paused && S.V > 5) pulse(R, Math.min(.25, S.V / 400), 20);   // grondement de la piste
  }
  if (L && L.source && L.source.gamepad){                       // --- poussée, vitesse, volets
    const gp = L.source.gamepad, ax = gp.axes, b = gp.buttons;
    const x = ax[2] || 0, y = ax[3] || 0, squeeze = b[1] && b[1].pressed;
    const before = detentIdx(S.lever);
    if (squeeze) setLever(S.lever - dz(y) * 0.35 * dt);
    else {
      if (flick(L, "up", y < -0.7, y > -0.3)) setLever(nextDetent(S.lever, 1));
      if (flick(L, "down", y > 0.7, y < 0.3)) setLever(nextDetent(S.lever, -1));
    }
    if (flick(L, "right", x > 0.7, x < 0.3)) setTgt(S.tgt + 5);
    if (flick(L, "left", x < -0.7, x > -0.3)) setTgt(S.tgt - 5);
    if (detentIdx(S.lever) !== before) pulse(L, .6, 50);
    if (edge(L, "X", b[4])){ setConf(S.conf + 1); pulse(L, .4, 40); }
    if (edge(L, "Y", b[5])){ setConf(S.conf - 1); pulse(L, .4, 40); }
    if (edge(L, "stick", b[3])) needPlace = true;              // recentrer la tête dans le siège
  }
}

/* ================================================================ recalage de la tête dans le siège */
let needPlace = false, placeFrames = 0;
const _p = new THREE.Vector3(), _q = new THREE.Quaternion(), _e = new THREE.Euler(0, 0, 0, "YXZ");
function place(){
  // pose de la tête dans l'espace du casque (référence local-floor), indépendante du rig
  // three.js recopie la pose du casque dans `camera` en coordonnées locales au rig (= espace de référence)
  const headLocal = camera.position.clone();
  _e.setFromQuaternion(camera.quaternion);
  if (++placeFrames < 6 && headLocal.y < 0.3) return;
  const yaw = _e.y;
  rig.rotation.set(0, -yaw, 0);
  const off = headLocal.clone().applyAxisAngle(new THREE.Vector3(0, 1, 0), -yaw);
  rig.position.set(-off.x, -off.y, -off.z);              // la tête réelle tombe sur l'origine du poste (= EYE)
  needPlace = false; placeFrames = 0;
}

/* ================================================================ son de réacteur (bruit filtré qui suit N1) */
let engine = null;
function startEngine(){
  if (engine || typeof actx === "undefined" || !actx) return;
  const len = 2 * actx.sampleRate, buf = actx.createBuffer(1, len, actx.sampleRate), d = buf.getChannelData(0);
  let last = 0; for (let i = 0; i < len; i++){ last = (last + 0.02 * (Math.random() * 2 - 1)) / 1.02; d[i] = last * 3.5; }   // bruit brun
  const src = actx.createBufferSource(); src.buffer = buf; src.loop = true;
  const lp = actx.createBiquadFilter(); lp.type = "lowpass"; lp.frequency.value = 300;
  const whine = actx.createOscillator(); whine.type = "triangle"; whine.frequency.value = 600;
  const wg = actx.createGain(); wg.gain.value = 0;
  const gain = actx.createGain(); gain.gain.value = 0;
  src.connect(lp); lp.connect(gain); whine.connect(wg); wg.connect(gain); gain.connect(actx.destination);
  src.start(); whine.start();
  engine = {lp, gain, whine, wg};
}
function updateEngine(){
  if (!engine) return;
  const n1 = n1Of(S.tf) / 100, on = opts.sound && !paused && !S.crashed;
  const t = actx.currentTime;
  engine.gain.gain.setTargetAtTime(on ? 0.05 + 0.22 * n1 * n1 : 0, t, 0.2);
  engine.lp.frequency.setTargetAtTime(180 + 900 * n1, t, 0.3);
  engine.whine.frequency.setTargetAtTime(300 + 2200 * n1, t, 0.3);
  engine.wg.gain.setTargetAtTime(0.012 * n1, t, 0.3);
}
function stopEngine(){ if (engine){ engine.gain.gain.setTargetAtTime(0, actx.currentTime, 0.1); } }

/* ================================================================ boucle */
let frameNo = 0, xrMode = null;
const sky = scene.getObjectByName("sky");
function updateWorld(){
  // avion : position et attitude issues du simulateur
  ac.position.set(S.x, S.h, -S.y);
  ac.rotation.set(S.th, -S.psi, -S.phi, "YXZ");
  sky.position.copy(ac.position);
  // PAPI vus depuis les yeux
  const eye = cabin.getWorldPosition(_p), dx = AIMX - eye.x, a = Math.atan2(eye.y, Math.max(1, dx)) / D2R;
  const whites = dx > 0 ? [2.5, 2.83, 3.17, 3.5].filter(t => a > t).length : 4;
  papi.forEach((m, i) => { const w = i < whites; m.material.color.setHex(w ? 0xffffff : 0xff2a1f); papiHalo[i].material.color.setHex(w ? 0xffffff : 0xff3b30); });
  // commandes 3D
  stickPivot.rotation.set(-S.de * 0.35, 0, -S.da * 0.35, "YXZ");
  levers.forEach(l => l.rotation.x = -(S.lever * 70 - 35) * D2R);
  gearHandle.position.y = S.gear ? -0.36 : -0.3;
}
renderer.setAnimationLoop(t => {
  if (!xrMode) return;
  if (renderer.xr.isPresenting){ if (needPlace) place(); readControllers(t); }
  frame(performance.now(), true);                       // le simulateur avance et redessine ses canvas
  frameNo++;
  screens.forEach((m, i) => { if (i === 0 || frameNo % 3 === i % 3){ m.userData.tex.needsUpdate = true; fitScreen(m); } });
  drawLesson();
  updateWorld();
  updateEngine();
  renderer.render(scene, camera);
});

/* ================================================================ entrée / sortie */
function begin(){
  xrMode = "vr"; window.XR_ON = true;
  document.body.classList.add("xr");
  ensureAudio(); startEngine();
  dispatchEvent(new Event("resize"));                   // les canvas passent en grande taille (CSS body.xr)
}
function end(){
  xrMode = null; window.XR_ON = false; stickDrag = false; brakeHeld = false; stopEngine();
  document.body.classList.remove("xr", "xr-apercu");
  rig.position.set(0, 0, 0); rig.rotation.set(0, 0, 0);
  dispatchEvent(new Event("resize"));
}
function enter(){
  const req = navigator.xr.requestSession("immersive-vr", {requiredFeatures:["local-floor"], optionalFeatures:["hand-tracking"]});
  req.then(async session => {
    begin();
    await renderer.xr.setSession(session);
    needPlace = true; placeFrames = 0;
    session.addEventListener("end", end);
    session.addEventListener("visibilitychange", () => { if (session.visibilityState !== "visible" && !paused){ paused = true; syncControls(); lpKey = ""; } });
  }).catch(err => alert("Impossible d'entrer dans le casque : " + err.message));
}
$("xrVR").textContent = "Casque : cockpit 3D";
$("xrVR").onclick = enter;
$("xrAR").remove();

(async () => {
  if (!navigator.xr) return;
  $("xrVR").hidden = !(await navigator.xr.isSessionSupported("immersive-vr").catch(() => false));
})();

// Aperçu sur ordinateur : #vr-apercu (clavier comme d'habitude, clic sur les boutons du panneau, Échap pour sortir)
function apercu(){
  document.body.classList.add("xr-apercu");
  const resize = () => { renderer.setSize(innerWidth, innerHeight, false); camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix(); };
  resize(); addEventListener("resize", resize);
  camera.rotation.set(-0.1, 0, 0);
  begin();
  addEventListener("keydown", e => {
    if (e.key === "Escape"){ end(); history.replaceState(null, "", location.pathname); }
    // regarder autour : touches 1 à 4 (devant, planche, panneau leçon, gauche)
    const looks = {"1":[-0.1, 0], "2":[-0.55, 0], "3":[-0.25, -0.9], "4":[-0.2, 0.6]};
    if (looks[e.key]){ camera.rotation.set(looks[e.key][0], looks[e.key][1], 0, "YXZ"); }
  });
  canvas.addEventListener("click", e => {
    const v = new THREE.Vector2(e.clientX / innerWidth * 2 - 1, -(e.clientY / innerHeight) * 2 + 1);
    raycaster.setFromCamera(v, camera);
    const h = hitLesson(raycaster.ray.origin.clone(), raycaster.ray.direction.clone()); if (h && h.btn) clickBtn(h.btn);
  });
}
if (location.hash === "#vr-apercu") apercu();
// Accès de test (console)
window.__minimancheVR = {controllers, readControllers, camera, scene, ac, cabin};
