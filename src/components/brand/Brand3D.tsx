"use client";

/* SEYF — objetos 3D de la landing (three.js, sin assets externos), laca perlada
   sobre relieve tipo espuma:
     - "coin":  moneda perla con el símbolo SEYF en relieve (ahorro, saldo).
     - "vault": bóveda violeta con perilla lima que gira al aparecer (bóvedas).
     - "bolt":  moneda lima con el rayo en relieve (adelanto).
   Entran con un rebote, se quedan quietos y se giran arrastrando el dedo de lado
   (el scroll vertical sigue libre). Solo se dibujan mientras se mueven.
   Se usan a través de BrandObject, que decide entre 3D e imagen fija. */
import React, { useEffect, useRef } from "react";
import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import type { BrandObjectKind } from "./BrandObject";
import { acquireStage, releaseStage, type Stage } from "./stage3d";
import { ARCS, LIME, VIOLET, buildArc } from "./Symbol3D";

const PEARL = 0xefecf8;
const INK = 0x16112b;

/** En móvil, material estándar: sin laca, iridiscencia ni brillo de tela, que son lo más caro por píxel. */
function lacquer(color: number, { bump, mobile }: Stage, extra: Partial<THREE.MeshPhysicalMaterialParameters> = {}) {
  const { iridescence = 0.3, sheen = 0.5, ...rest } = extra;
  const base = { color, metalness: 0.05, bumpMap: bump, bumpScale: 0.45, ...rest };
  if (mobile) return new THREE.MeshStandardMaterial({ ...base, roughness: 0.22 });
  return new THREE.MeshPhysicalMaterial({
    ...base,
    roughness: 0.3,
    clearcoat: 1,
    clearcoatRoughness: 0.1,
    iridescence,
    iridescenceIOR: 1.4,
    iridescenceThicknessRange: [180, 420],
    sheen,
    sheenRoughness: 0.4,
    sheenColor: new THREE.Color(0xffffff),
  });
}

/** Moneda con canto biselado, eje hacia la cámara. Radio 1, grosor 0.24. */
function coinBody(mat: THREE.Material, mobile: boolean) {
  const h = 0.12;
  const pts = [
    [0, -h], [0.9, -h], [0.97, -h + 0.02], [1, -h + 0.06],
    [1, h - 0.06], [0.97, h - 0.02], [0.9, h], [0, h],
  ].map(([x, y]) => new THREE.Vector2(x, y));
  const body = new THREE.LatheGeometry(pts, mobile ? 48 : 112);
  body.rotateX(Math.PI / 2);
  const g = new THREE.Group();
  g.add(new THREE.Mesh(body, mat));
  // aro en relieve en ambas caras
  const rim = new THREE.TorusGeometry(0.86, 0.035, mobile ? 8 : 16, mobile ? 48 : 112);
  for (const z of [h, -h]) {
    const m = new THREE.Mesh(rim, mat);
    m.position.z = z;
    g.add(m);
  }
  return { group: g, face: h };
}

function buildCoin(stage: Stage) {
  const { group, face } = coinBody(lacquer(PEARL, stage), stage.mobile);
  // el símbolo SEYF en relieve, al frente y atrás
  const s = 0.46;
  for (const side of [1, -1]) {
    const emblem = new THREE.Group();
    ARCS.forEach((a) => emblem.add(buildArc(a, lacquer(a.color, stage, { emissive: new THREE.Color(a.color), emissiveIntensity: 0.06 }), stage.mobile)));
    emblem.scale.setScalar(s);
    emblem.position.z = side * face;
    if (side < 0) emblem.rotation.y = Math.PI;
    group.add(emblem);
  }
  return { root: group, fit: 1.05 };
}

function buildBolt(stage: Stage) {
  const { group, face } = coinBody(lacquer(0xc2f53a, stage, { emissive: new THREE.Color(0x9fd420), emissiveIntensity: 0.08, iridescence: 0.1, sheen: 0.15 }), stage.mobile);
  const shape = new THREE.Shape();
  const P: [number, number][] = [[0.1, 0.62], [-0.42, -0.05], [-0.05, -0.05], [-0.15, -0.62], [0.42, 0.08], [0.05, 0.08]];
  shape.moveTo(P[0][0], P[0][1]);
  P.slice(1).forEach(([x, y]) => shape.lineTo(x, y));
  shape.closePath();
  const geo = new THREE.ExtrudeGeometry(shape, { depth: 0.06, bevelEnabled: true, bevelThickness: 0.03, bevelSize: 0.025, bevelSegments: 4 });
  geo.scale(0.95, 0.95, 1);
  const ink = lacquer(INK, stage, { bumpScale: 0.2, iridescence: 0.15 });
  for (const side of [1, -1]) {
    const m = new THREE.Mesh(geo, ink);
    m.position.z = side * (face - 0.01);
    if (side < 0) m.rotation.y = Math.PI;
    group.add(m);
  }
  return { root: group, fit: 1.05 };
}

function buildVault(stage: Stage) {
  const g = new THREE.Group();
  const violet = lacquer(VIOLET, stage, { emissive: new THREE.Color(VIOLET), emissiveIntensity: 0.05 });
  const lime = lacquer(LIME, stage, { emissive: new THREE.Color(LIME), emissiveIntensity: 0.05 });
  const ink = lacquer(INK, stage, { bumpScale: 0.2, iridescence: 0.15 });
  const D = 1.3;
  g.add(new THREE.Mesh(new RoundedBoxGeometry(2, 2, D, stage.mobile ? 3 : 6, 0.32), violet));
  // puerta: placa redonda con perilla de tres brazos
  const plate = new THREE.CylinderGeometry(0.66, 0.66, 0.1, stage.mobile ? 40 : 80);
  plate.rotateX(Math.PI / 2);
  const door = new THREE.Mesh(plate, lime);
  door.position.z = D / 2 + 0.03;
  g.add(door);
  const dial = new THREE.Group();
  const spoke = new THREE.CapsuleGeometry(0.05, 0.78, 6, 12);
  for (const a of [0, Math.PI / 3, (2 * Math.PI) / 3]) {
    const m = new THREE.Mesh(spoke, ink);
    m.rotation.z = a;
    dial.add(m);
  }
  dial.add(new THREE.Mesh(new THREE.SphereGeometry(0.15, 24, 16), ink));
  dial.position.z = D / 2 + 0.14;
  g.add(dial);
  // bisagras y patas
  const hinge = new THREE.CapsuleGeometry(0.07, 0.24, 6, 12);
  for (const y of [0.55, -0.55]) {
    const m = new THREE.Mesh(hinge, ink);
    m.position.set(-1.0, y, D / 2 - 0.12);
    g.add(m);
  }
  const foot = new RoundedBoxGeometry(0.34, 0.16, 0.5, 3, 0.07);
  for (const x of [-0.62, 0.62]) {
    const m = new THREE.Mesh(foot, ink);
    m.position.set(x, -1.06, 0);
    g.add(m);
  }
  return { root: g, fit: 1.55, dial };
}

const easeOutBack = (x: number) => 1 + 2.5 * Math.pow(x - 1, 3) + 1.5 * Math.pow(x - 1, 2);

const INTRO = 1.4; // segundos que dura la entrada

export default function Brand3D({
  kind,
  onUnavailable,
}: {
  kind: BrandObjectKind;
  /** El equipo no tiene WebGL. */
  onUnavailable: () => void;
}) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const stage = acquireStage();
    if (!stage) {
      onUnavailable();
      return;
    }

    const scene = new THREE.Scene();
    const key = new THREE.DirectionalLight(0xffffff, 1.3);
    key.position.set(3, 4, 5);
    scene.add(key);
    if (!stage.mobile) {
      const rimV = new THREE.PointLight(VIOLET, 16, 12);
      rimV.position.set(-3, -1.5, -1.5);
      const rimL = new THREE.PointLight(LIME, 9, 12);
      rimL.position.set(3, 2, -1);
      scene.add(rimV, rimL);
    }

    const built = kind === "vault" ? buildVault(stage) : kind === "bolt" ? buildBolt(stage) : buildCoin(stage);
    const dial: THREE.Group | null = "dial" in built ? (built.dial as THREE.Group) : null;
    // pose de reposo: un poco de tres cuartos para que se lea el volumen
    built.root.rotation.set(kind === "vault" ? -0.16 : -0.28, kind === "vault" ? -0.5 : -0.62, kind === "vault" ? 0 : 0.08);
    const rig = new THREE.Group(); // dedo + entrada
    rig.add(built.root);
    scene.add(rig);

    const camera = new THREE.PerspectiveCamera(30, 1, 0.1, 50);
    const paint = () => {
      camera.aspect = (canvas.clientWidth || 1) / (canvas.clientHeight || 1);
      const half = Math.tan(((camera.fov / 2) * Math.PI) / 180);
      // cabe a lo alto y a lo ancho, con aire para el rebote
      camera.position.z = (built.fit * 1.12) / (half * Math.min(1, camera.aspect));
      camera.updateProjectionMatrix();
      stage.paint(canvas, scene, camera, 0.95);
    };

    let t = 0;
    const drag = { on: false, x: 0, vel: 0, rot: 0 };
    const step = (dt: number) => {
      t = Math.min(INTRO, t + dt);
      // inercia del dedo: frena poco a poco y regresa suave a su pose
      if (!drag.on) {
        const f = dt * 60; // cuadros de 60 Hz transcurridos
        drag.rot += drag.vel * f;
        drag.vel *= Math.pow(0.94, f);
        if (Math.abs(drag.vel) < 0.002) {
          drag.vel = 0;
          drag.rot *= Math.pow(0.96, f);
          if (Math.abs(drag.rot) < 0.002) drag.rot = 0;
        }
      }
      // entrada: crece con rebote y da una vuelta; la perilla gira al abrir
      rig.scale.setScalar(Math.max(0.001, easeOutBack(Math.min(1, t / 0.9))));
      rig.rotation.y = drag.rot + (1 - easeOutBack(Math.min(1, t / 1.1))) * Math.PI * 1.2;
      if (dial) dial.rotation.z = (1 - t / INTRO) * Math.PI * 2;
      paint();
      return t < INTRO || drag.on || drag.vel !== 0 || drag.rot !== 0;
    };

    // fuera de pantalla no se dibuja; al volver sigue donde iba
    let visible = false;
    const io = new IntersectionObserver(([e]) => {
      visible = e.isIntersecting;
      if (visible) stage.play(step);
      else stage.pause(step);
    });
    io.observe(canvas);
    const repaint = () => visible && stage.play(step);
    const ro = new ResizeObserver(repaint);
    ro.observe(canvas);
    const offRestore = stage.onRestore(repaint);

    // girar con el dedo: solo el arrastre horizontal (touch-action: pan-y deja el scroll)
    const onDown = (e: PointerEvent) => {
      drag.on = true;
      drag.x = e.clientX;
      drag.vel = 0;
      canvas.setPointerCapture?.(e.pointerId);
      stage.play(step);
    };
    const onMove = (e: PointerEvent) => {
      if (!drag.on) return;
      const dx = e.clientX - drag.x;
      drag.x = e.clientX;
      drag.vel = dx * 0.012;
      drag.rot += drag.vel;
    };
    const onUp = () => {
      drag.on = false;
    };
    canvas.addEventListener("pointerdown", onDown);
    canvas.addEventListener("pointermove", onMove);
    canvas.addEventListener("pointerup", onUp);
    canvas.addEventListener("pointercancel", onUp);

    return () => {
      stage.pause(step);
      offRestore();
      ro.disconnect();
      io.disconnect();
      canvas.removeEventListener("pointerdown", onDown);
      canvas.removeEventListener("pointermove", onMove);
      canvas.removeEventListener("pointerup", onUp);
      canvas.removeEventListener("pointercancel", onUp);
      scene.traverse((o) => {
        if (!(o instanceof THREE.Mesh)) return;
        o.geometry.dispose();
        o.material.dispose();
      });
      releaseStage();
    };
  }, [kind, onUnavailable]);

  return <canvas ref={ref} style={{ width: "100%", height: "100%", display: "block", touchAction: "pan-y" }} />;
}
