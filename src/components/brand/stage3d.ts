/* SEYF — un solo contexto WebGL para todo el 3D de la página.
   Los navegadores limitan los contextos y cada uno cuesta memoria de GPU. Aquí
   un renderer fuera del documento dibuja cada escena y copia el resultado al
   canvas 2D de quien la pidió, así que cada objeto conserva su lugar, capa y
   opacidad en la página. También comparten entorno, relieve y ciclo de dibujo,
   que solo corre mientras alguien se está moviendo. En móvil no se usa: ver
   shouldUseStatic3D. */
import * as THREE from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { makeBumpTexture } from "./Symbol3D";

/** Avanza `dt` segundos y dibuja. Devuelve si hay que seguir animando. */
export type Step = (dt: number) => boolean;

export type Stage = {
  bump: THREE.Texture;
  /** Dibuja la escena en `target`, al tamaño que ocupa en la página. */
  paint(target: HTMLCanvasElement, scene: THREE.Scene, camera: THREE.Camera, exposure?: number): void;
  play(step: Step): void;
  pause(step: Step): void;
  /** Avisa cuando el navegador recupera el contexto y hay que volver a dibujar. */
  onRestore(repaint: () => void): () => void;
};

let current: { stage: Stage; dispose: () => void } | null = null;
let users = 0;

/** `null` si el equipo no tiene WebGL. Quien lo pide lo devuelve con `releaseStage`. */
export function acquireStage(): Stage | null {
  if (!current) {
    try {
      current = createStage();
    } catch {
      return null;
    }
  }
  users++;
  return current.stage;
}

export function releaseStage() {
  users--;
  if (users > 0 || !current) return;
  current.dispose();
  current = null;
}

function createStage() {
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.setScissorTest(true);

  const makeEnvironment = () => {
    const pmrem = new THREE.PMREMGenerator(renderer);
    const room = new RoomEnvironment();
    const target = pmrem.fromScene(room, 0.04);
    room.dispose();
    pmrem.dispose();
    return target;
  };
  let environment = makeEnvironment();
  const bump = makeBumpTexture();

  // el lienzo compartido solo crece: cambiarle el tamaño en cada cuadro es caro
  const size = { w: 0, h: 0 };
  const paint: Stage["paint"] = (target, scene, camera, exposure = 1) => {
    if (renderer.getContext().isContextLost()) return; // se queda el último cuadro
    const ratio = Math.min(window.devicePixelRatio, 2);
    const w = Math.max(1, Math.round(target.clientWidth * ratio));
    const h = Math.max(1, Math.round(target.clientHeight * ratio));
    if (w > size.w || h > size.h) {
      size.w = Math.max(w, size.w);
      size.h = Math.max(h, size.h);
      renderer.setSize(size.w, size.h, false);
    }
    renderer.setViewport(0, 0, w, h);
    renderer.setScissor(0, 0, w, h);
    renderer.toneMappingExposure = exposure;
    scene.environment = environment.texture;
    renderer.render(scene, camera);

    if (target.width !== w || target.height !== h) {
      target.width = w;
      target.height = h;
    }
    const ctx = target.getContext("2d");
    if (!ctx) return;
    ctx.globalCompositeOperation = "copy"; // reemplaza el cuadro anterior, con su transparencia
    // WebGL cuenta desde abajo y el canvas 2D desde arriba
    ctx.drawImage(renderer.domElement, 0, size.h - h, w, h, 0, 0, w, h);
  };

  const steps = new Set<Step>();
  let raf = 0;
  let last = 0;
  const tick = (now: number) => {
    // tras una pausa no salta en la animación
    const dt = last ? Math.min((now - last) / 1000, 0.05) : 0;
    last = now;
    for (const step of [...steps]) if (!step(dt)) steps.delete(step);
    raf = steps.size ? requestAnimationFrame(tick) : 0;
  };

  const repaints = new Set<() => void>();
  const onRestored = () => {
    environment.dispose();
    environment = makeEnvironment();
    repaints.forEach((repaint) => repaint());
  };
  renderer.domElement.addEventListener("webglcontextrestored", onRestored);

  const stage: Stage = {
    bump,
    paint,
    play(step) {
      steps.add(step);
      if (raf) return;
      last = 0;
      raf = requestAnimationFrame(tick);
    },
    pause(step) {
      steps.delete(step);
    },
    onRestore(repaint) {
      repaints.add(repaint);
      return () => repaints.delete(repaint);
    },
  };
  const dispose = () => {
    cancelAnimationFrame(raf);
    renderer.domElement.removeEventListener("webglcontextrestored", onRestored);
    environment.dispose();
    bump.dispose();
    renderer.dispose();
    renderer.forceContextLoss(); // libera la GPU ya, sin esperar al recolector
  };
  return { stage, dispose };
}
