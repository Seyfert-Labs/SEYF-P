/* SEYF — piezas del símbolo de marca en 3D (three.js, sin assets externos).
   Los dos arcos del logo (violeta + lima) son toros parciales con tapas redondas
   que se entrelazan en z, igual que el SVG. */
import * as THREE from "three";

export const LIME = 0xcdfc4a;
export const VIOLET = 0x8357f5;

// Geometría derivada de public/brand/seyf-symbol.svg (unidades SVG / 100, eje y hacia arriba).
const R = 0.754;
const TUBE = 0.2175;
const ARC = (284 * Math.PI) / 180;
export const ARCS = [
  { color: VIOLET, cx: 0.218, cy: -0.508, start: (183 * Math.PI) / 180, lift: 1 },
  { color: LIME, cx: -0.218, cy: 0.508, start: (2.96 * Math.PI) / 180, lift: -1 },
];
// Desplazamiento en z que hace que los arcos se "crucen" en lugar de atravesarse.
const weave = (y: number, lift: number) => lift * 0.1 * Math.tanh(-y / 0.3);

/** Relieve procedural: puntos suaves repetibles, para que la luz "rasque" la superficie. */
export function makeBumpTexture(size = 256) {
  const c = document.createElement("canvas");
  c.width = c.height = size;
  const g = c.getContext("2d")!;
  g.fillStyle = "#808080";
  g.fillRect(0, 0, size, size);
  let seed = 11;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < 2600; i++) {
    const x = rnd() * size;
    const y = rnd() * size;
    const r = 1 + rnd() * 3.2;
    const v = rnd() > 0.5 ? 255 : 0;
    const grd = g.createRadialGradient(x, y, 0, x, y, r);
    grd.addColorStop(0, `rgba(${v},${v},${v},0.5)`);
    grd.addColorStop(1, `rgba(${v},${v},${v},0)`);
    g.fillStyle = grd;
    // repite en los bordes para que el patrón empalme
    for (const dx of [-size, 0, size]) for (const dy of [-size, 0, size]) {
      g.beginPath();
      g.arc(x + dx, y + dy, r, 0, Math.PI * 2);
      g.fill();
    }
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(14, 2);
  return t;
}

export function buildArc(a: (typeof ARCS)[number], mat: THREE.Material, lite = false) {
  const g = new THREE.Group();
  const torus = lite ? new THREE.TorusGeometry(R, TUBE, 16, 64, ARC) : new THREE.TorusGeometry(R, TUBE, 32, 140, ARC);
  torus.rotateZ(a.start);
  torus.translate(a.cx, a.cy, 0);
  const pos = torus.attributes.position;
  for (let i = 0; i < pos.count; i++) pos.setZ(i, pos.getZ(i) + weave(pos.getY(i), a.lift));
  torus.computeVertexNormals();
  g.add(new THREE.Mesh(torus, mat));
  // tapas redondas (stroke-linecap: round)
  const cap = lite ? new THREE.SphereGeometry(TUBE, 16, 12) : new THREE.SphereGeometry(TUBE, 28, 20);
  for (const ang of [a.start, a.start + ARC]) {
    const x = a.cx + R * Math.cos(ang);
    const y = a.cy + R * Math.sin(ang);
    const m = new THREE.Mesh(cap, mat);
    m.position.set(x, y, weave(y, a.lift));
    g.add(m);
  }
  return g;
}
