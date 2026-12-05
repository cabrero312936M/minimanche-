// Minimanche — cockpit en réalité virtuelle / mixte pour Meta Quest 3 (WebXR + Three.js).
//
// Principe : on réutilise TOUT le simulateur de index.html (modèle de vol, leçons, écrans dessinés en canvas).
// Ce module se contente de :
//   - afficher les canvas existants (vue latérale, PFD, ND, ECAM) comme écrans dans un cockpit 3D ;
//   - lire les manettes du Quest et les traduire en commandes du simulateur ;
//   - dessiner un panneau « leçon » cliquable au rayon de la manette.
// Les variables et fonctions du simulateur (S, paused, stickDrag, setGear…) sont globales dans index.html :
// un module y accède directement.
//
// Aperçu sur ordinateur (sans casque) : ajouter #vr-apercu à l'adresse.
import * as THREE from "three";

const $ = id => document.getElementById(id);
const D2R = Math.PI / 180;

/* ---------------------------------------------------------------- rendu */
const canvas = document.createElement("canvas"); canvas.id = "xrCanvas"; document.body.appendChild(canvas);
const renderer = new THREE.WebGLRenderer({canvas, antialias:true, alpha:true});
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.xr.enabled = true;
renderer.xr.setReferenceSpaceType("local-floor");
renderer.outputColorSpace = THREE.SRGBColorSpace;

const scene = new THREE.Scene();
const BG = new THREE.Color(0x0b1218);
scene.background = BG;
const camera = new THREE.PerspectiveCamera(75, 1, 0.03, 100);
camera.position.set(0, 1.2, 0);
scene.add(new THREE.AmbientLight(0xffffff, 0.9));
const sun = new THREE.DirectionalLight(0xffffff, 1.1); sun.position.set(0.5, 3, 1); scene.add(sun);

// Le cockpit entier est dans un groupe placé sur la tête du pilote (origine = yeux, -z = devant).
const cockpit = new THREE.Group(); cockpit.position.set(0, 1.2, 0); scene.add(cockpit);

/* ---------------------------------------------------------------- écrans = canvas du simulateur */
function screen(canvasEl, widthM, pos, rot = [0, 0, 0]){
  const tex = new THREE.CanvasTexture(canvasEl);
  tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4; tex.minFilter = THREE.LinearFilter;
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({map:tex, toneMapped:false}));
  mesh.position.set(...pos); mesh.rotation.set(...rot.map(a => a * D2R));
  mesh.userData = {tex, canvasEl, widthM};
  // cadre sombre autour de l'écran
  const bezel = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshStandardMaterial({color:0x1c2127, roughness:.8}));
  bezel.position.z = -0.004; mesh.add(bezel); mesh.userData.bezel = bezel;
  cockpit.add(mesh);
  return mesh;
}
function fitScreen(m){
  const c = m.userData.canvasEl, w = m.userData.widthM, h = w * (c.height || 1) / (c.width || 1);
  m.scale.set(w, h, 1);
  m.userData.bezel.scale.set(1 + 0.04 / w, 1 + 0.04 / h, 1);
}
// Disposition (mètres, depuis les yeux) : « pare-brise » = vue latérale en haut, planche de bord en dessous.
const scrView = screen($("view"), 1.7, [0, 0.27, -1.55]);
const scrPFD  = screen($("pfd"),  0.46, [-0.27, -0.33, -0.78], [-18, 8, 0]);
const scrND   = screen($("nd"),   0.36, [ 0.17, -0.33, -0.80], [-18, -4, 0]);
const scrEWD  = screen($("ewd"),  0.36, [ 0.55, -0.31, -0.70], [-18, -28, 0]);
const screens = [scrView, scrPFD, scrND, scrEWD];

// Planche de bord et casquette (glareshield)
const panelMat = new THREE.MeshStandardMaterial({color:0x2a3036, roughness:.9});
const panel = new THREE.Mesh(new THREE.BoxGeometry(1.55, 0.36, 0.04), panelMat);
panel.position.set(0.08, -0.36, -0.83); panel.rotation.x = -18 * D2R; cockpit.add(panel);
const glare = new THREE.Mesh(new THREE.BoxGeometry(1.65, 0.04, 0.22), new THREE.MeshStandardMaterial({color:0x15191d, roughness:.9}));
glare.position.set(0.08, -0.14, -0.8); cockpit.add(glare);
const cockpitDecor = [panel, glare];

/* ---------------------------------------------------------------- panneau leçon (canvas dessiné ici) */
const LP = document.createElement("canvas"); LP.width = 900; LP.height = 1100;
const lpTex = new THREE.CanvasTexture(LP); lpTex.colorSpace = THREE.SRGBColorSpace;
const lesson = new THREE.Mesh(new THREE.PlaneGeometry(0.62, 0.62 * 1100 / 900), new THREE.MeshBasicMaterial({map:lpTex, toneMapped:false, transparent:true}));
lesson.position.set(-0.86, -0.02, -0.72); lesson.rotation.y = 42 * D2R;
cockpit.add(lesson);
const BTN = [  // zones cliquables du panneau (pixels du canvas)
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
  g.fillStyle = "rgba(21,30,38,.94)"; g.beginPath(); g.roundRect(0, 0, LP.width, LP.height, 36); g.fill();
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

/* ---------------------------------------------------------------- aide des manettes (petit panneau sous la planche) */
const HELP = document.createElement("canvas"); HELP.width = 1400; HELP.height = 200;
(() => {
  const g = HELP.getContext("2d");
  g.fillStyle = "rgba(21,30,38,.9)"; g.beginPath(); g.roundRect(0, 0, 1400, 200, 28); g.fill();
  g.font = "600 30px system-ui,sans-serif"; g.fillStyle = "#4dd4e6";
  g.fillText("Manette DROITE = minimanche", 30, 52); g.fillText("Manette GAUCHE = manettes de poussée", 730, 52);
  g.font = "26px system-ui,sans-serif"; g.fillStyle = "#c3ced8";
  g.fillText("Joystick : tirer / pousser, incliner", 30, 96);
  g.fillText("A : train   ·   B : A/THR   ·   gâchette : freins", 30, 136);
  g.fillText("Poignée + joystick : trim (loi directe)", 30, 176);
  g.fillText("Joystick ↑↓ : cran suivant / précédent", 730, 96);
  g.fillText("X / Y : volets + / −   ·   joystick ←→ : vitesse −/+", 730, 136);
  g.fillText("Poignée + joystick : poussée fine   ·   clic : recentrer", 730, 176);
})();
const helpTex = new THREE.CanvasTexture(HELP); helpTex.colorSpace = THREE.SRGBColorSpace;
const help = new THREE.Mesh(new THREE.PlaneGeometry(0.9, 0.9 * 200 / 1400), new THREE.MeshBasicMaterial({map:helpTex, transparent:true, toneMapped:false}));
help.position.set(0.08, -0.58, -0.7); help.rotation.x = -40 * D2R; cockpit.add(help);

/* ---------------------------------------------------------------- manettes : modèles, rayons, entrées */
const controllers = [0, 1].map(i => {
  const ctl = renderer.xr.getController(i), grip = renderer.xr.getControllerGrip(i);
  scene.add(ctl, grip);
  const ray = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, -1)]),
    new THREE.LineBasicMaterial({color:0xff8a3d, transparent:true, opacity:.8}));
  ray.visible = false; ctl.add(ray);
  const c = {ctl, grip, ray, hand:null, source:null, prev:{}};
  ctl.addEventListener("connected", e => { c.hand = e.data.handedness; c.source = e.data; grip.add(model(c.hand)); });
  ctl.addEventListener("disconnected", () => { c.hand = null; c.source = null; grip.clear(); });
  ctl.addEventListener("selectstart", () => onTrigger(c, true));
  ctl.addEventListener("selectend", () => onTrigger(c, false));
  return c;
});
// Modèles simples : minimanche (droite) et poignée des manettes de poussée (gauche)
function model(hand){
  const g = new THREE.Group();
  if (hand === "right"){
    const grip = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.022, 0.11, 16), new THREE.MeshStandardMaterial({color:0x2a2f35, roughness:.6}));
    grip.rotation.x = -0.35; g.add(grip);
    const btn = new THREE.Mesh(new THREE.CylinderGeometry(0.007, 0.007, 0.006, 12), new THREE.MeshStandardMaterial({color:0xc92a2a}));
    btn.position.set(0, 0.056, -0.018); g.add(btn);
  } else if (hand === "left"){
    const lever = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.03, 0.035), new THREE.MeshStandardMaterial({color:0xd7dde3, roughness:.5}));
    lever.position.y = 0.03; g.add(lever);
    const stem = new THREE.Mesh(new THREE.BoxGeometry(0.012, 0.05, 0.012), new THREE.MeshStandardMaterial({color:0x59626b}));
    g.add(stem);
  }
  return g;
}

const raycaster = new THREE.Raycaster(), _m = new THREE.Matrix4();
function rayHit(c){
  _m.identity().extractRotation(c.ctl.matrixWorld);
  raycaster.ray.origin.setFromMatrixPosition(c.ctl.matrixWorld);
  raycaster.ray.direction.set(0, 0, -1).applyMatrix4(_m);
  const hit = raycaster.intersectObject(lesson, false)[0];
  if (!hit) return null;
  const px = hit.uv.x * LP.width, py = (1 - hit.uv.y) * LP.height;
  return {dist:hit.distance, btn:(BTN.find(b => px >= b.x && px <= b.x + b.w && py >= b.y && py <= b.y + b.h) || {}).id || null};
}
function onTrigger(c, down){
  const h = rayHit(c);
  if (down && h){ if (h.btn) { clickBtn(h.btn); pulse(c, .4, 40); } return; }
  if (c.hand === "right") brakeHeld = down && !h;           // gâchette droite hors panneau = freins
}
function pulse(c, v, ms){ const a = c.source && c.source.gamepad && c.source.gamepad.hapticActuators && c.source.gamepad.hapticActuators[0]; if (a && a.pulse) a.pulse(v, ms); }
const byHand = h => controllers.find(c => c.hand === h);
const dz = v => Math.abs(v) < 0.12 ? 0 : Math.sign(v) * (Math.abs(v) - 0.12) / 0.88;
const DETENTS = [0, 0.6, 0.8, 1];
const detentIdx = v => DETENTS.reduce((k, d, i) => v >= d - 0.004 ? i : k, 0);

let lastT = 0;
function readControllers(t){
  const dt = lastT ? Math.min(0.1, (t - lastT) / 1000) : 0; lastT = t;
  // rayons + survol des boutons
  hoverBtn = null;
  for (const c of controllers){
    if (!c.hand) continue;
    const h = rayHit(c);
    c.ray.visible = !!h; if (h){ c.ray.scale.z = h.dist; if (h.btn) hoverBtn = h.btn; }
  }
  const R = byHand("right"), Lc = byHand("left");
  // --- minimanche (droite)
  if (R && R.source && R.source.gamepad){
    const gp = R.source.gamepad, ax = gp.axes, b = gp.buttons;
    const x = dz(ax[2] || 0), y = dz(ax[3] || 0), squeeze = b[1] && b[1].pressed;
    stickDrag = true;
    if (squeeze && S.law === "direct"){ S.de = 0; S.da = x; S.trim = clamp(S.trim - y * 1.5 * D2R * dt, -6 * D2R, 18 * D2R); }
    else { S.de = y; S.da = x; }
    if (edge(R, "A", b[4])) { setGear(!S.gear); pulse(R, .5, 60); }
    if (edge(R, "B", b[5])) { toggleAthr(); pulse(R, .4, 40); }
    if (edge(R, "stick", b[3])) compensate();
    if (S.stallWarn && !paused && !S.crashed && Math.floor(t / 250) % 2) pulse(R, .7, 60);
  }
  // --- manettes de poussée et volets (gauche)
  if (Lc && Lc.source && Lc.source.gamepad){
    const gp = Lc.source.gamepad, ax = gp.axes, b = gp.buttons;
    const x = ax[2] || 0, y = ax[3] || 0, squeeze = b[1] && b[1].pressed;
    const before = detentIdx(S.lever);
    if (squeeze) setLever(S.lever - dz(y) * 0.35 * dt);
    else {
      if (flick(Lc, "up", y < -0.7, y > -0.3)) setLever(nextDetent(S.lever, 1));
      if (flick(Lc, "down", y > 0.7, y < 0.3)) setLever(nextDetent(S.lever, -1));
    }
    if (flick(Lc, "right", x > 0.7, x < 0.3)) setTgt(S.tgt + 5);
    if (flick(Lc, "left", x < -0.7, x > -0.3)) setTgt(S.tgt - 5);
    if (detentIdx(S.lever) !== before) pulse(Lc, .6, 50);
    if (edge(Lc, "X", b[4])) { setConf(S.conf + 1); pulse(Lc, .4, 40); }
    if (edge(Lc, "Y", b[5])) { setConf(S.conf - 1); pulse(Lc, .4, 40); }
    if (edge(Lc, "stick", b[3])) needPlace = true;            // recentrer le cockpit
  }
}
function edge(c, name, btn){ const on = !!(btn && btn.pressed), was = c.prev[name]; c.prev[name] = on; return on && !was; }
function flick(c, name, on, off){ if (on && !c.prev[name]){ c.prev[name] = true; return true; } if (off) c.prev[name] = false; return false; }
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

/* ---------------------------------------------------------------- placement devant le pilote */
let needPlace = false, placeFrames = 0;
const _p = new THREE.Vector3(), _d = new THREE.Vector3();
function place(){
  const xc = renderer.xr.getCamera(); xc.getWorldPosition(_p); xc.getWorldDirection(_d);
  if (++placeFrames < 6 && _p.y < 0.3) return;
  _d.y = 0; if (_d.lengthSq() < 1e-4) _d.set(0, 0, -1); _d.normalize();
  cockpit.position.set(_p.x, _p.y > 0.3 ? _p.y : 1.2, _p.z);
  cockpit.rotation.set(0, Math.atan2(-_d.x, -_d.z), 0);
  needPlace = false; placeFrames = 0;
}

/* ---------------------------------------------------------------- boucle */
let frameNo = 0, xrMode = null;
renderer.setAnimationLoop(t => {
  if (!xrMode) return;
  if (renderer.xr.isPresenting){ if (needPlace) place(); readControllers(t); }
  frame(performance.now(), true);                              // le simulateur avance et redessine ses canvas
  // textures : la vue latérale et le PFD à chaque image, ND/ECAM une image sur deux, le panneau leçon à la demande
  frameNo++;
  screens.forEach((m, i) => { if (i < 2 || frameNo % 2 === i % 2){ m.userData.tex.needsUpdate = true; fitScreen(m); } });
  drawLesson();
  renderer.render(scene, camera);
});

/* ---------------------------------------------------------------- entrée / sortie */
function begin(mode){
  xrMode = mode; window.XR_ON = true;
  document.body.classList.add("xr");
  ensureAudio();
  const ar = mode === "ar";
  scene.background = ar ? null : BG;
  cockpitDecor.forEach(m => m.visible = !ar);
  // les canvas changent de taille (CSS body.xr) : on force le simulateur à les redimensionner
  dispatchEvent(new Event("resize"));
}
function end(){
  xrMode = null; window.XR_ON = false; stickDrag = false; brakeHeld = false;
  document.body.classList.remove("xr", "xr-apercu");
  cockpit.position.set(0, 1.2, 0); cockpit.rotation.set(0, 0, 0);
  dispatchEvent(new Event("resize"));
}
function enter(mode){
  // requestSession doit partir directement du clic
  const req = navigator.xr.requestSession(mode === "ar" ? "immersive-ar" : "immersive-vr",
    {requiredFeatures:["local-floor"], optionalFeatures:["hand-tracking"]});
  req.then(async session => {
    begin(mode);
    await renderer.xr.setSession(session);
    needPlace = true; placeFrames = 0;
    session.addEventListener("end", end);
    session.addEventListener("visibilitychange", () => { if (session.visibilityState !== "visible" && !paused){ paused = true; syncControls(); lpKey = ""; } });
  }).catch(err => alert("Impossible d'entrer dans le casque : " + err.message));
}
$("xrVR").onclick = () => enter("vr");
$("xrAR").onclick = () => enter("ar");

(async () => {
  if (!navigator.xr) return;
  const vr = await navigator.xr.isSessionSupported("immersive-vr").catch(() => false);
  const ar = await navigator.xr.isSessionSupported("immersive-ar").catch(() => false);
  $("xrVR").hidden = !vr; $("xrAR").hidden = !ar;
})();

// Aperçu sur ordinateur : #vr-apercu dans l'adresse (le clavier pilote comme d'habitude, Échap pour sortir)
function apercu(){
  document.body.classList.add("xr-apercu");
  const resize = () => { renderer.setSize(innerWidth, innerHeight, false); camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix(); };
  resize(); addEventListener("resize", resize);
  camera.lookAt(0, 1.05, -1);
  begin("vr");
  addEventListener("keydown", e => { if (e.key === "Escape"){ end(); history.replaceState(null, "", location.pathname); } });
  canvas.addEventListener("click", e => {            // clic souris sur les boutons du panneau leçon
    const v = new THREE.Vector2(e.clientX / innerWidth * 2 - 1, -(e.clientY / innerHeight) * 2 + 1);
    raycaster.setFromCamera(v, camera); const hit = raycaster.intersectObject(lesson, false)[0];
    if (hit){ const px = hit.uv.x * LP.width, py = (1 - hit.uv.y) * LP.height; const b = BTN.find(b => px >= b.x && px <= b.x + b.w && py >= b.y && py <= b.y + b.h); if (b) clickBtn(b.id); }
  });
}
if (location.hash === "#vr-apercu") apercu();
// Accès de test (console) : manettes simulées
window.__minimancheVR = {controllers, readControllers};
