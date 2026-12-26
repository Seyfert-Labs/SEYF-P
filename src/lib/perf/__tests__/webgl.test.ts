import { describe, expect, it } from "vitest";
import { createFrameGate, getOptimalPixelRatio, needsStatic3D } from "../webgl";

describe("costo del 3D según el equipo", () => {
  it("limita los píxeles a 1.25 en móvil y 2 en escritorio", () => {
    expect(getOptimalPixelRatio(true, 3)).toBe(1.25);
    expect(getOptimalPixelRatio(false, 3)).toBe(2);
    expect(getOptimalPixelRatio(true, 1)).toBe(1);
  });

  it("usa imagen fija en gama baja o con movimiento reducido", () => {
    expect(needsStatic3D({ cores: 8, memory: 4 })).toBe(true);
    expect(needsStatic3D({ cores: 4, memory: 8 })).toBe(true);
    expect(needsStatic3D({ cores: 16, memory: 8, reducedMotion: true })).toBe(true);
    expect(needsStatic3D({ cores: 8, memory: 8 })).toBe(false);
  });

  it("sin dato de memoria (Safari), 4 núcleos no cuentan como gama baja", () => {
    expect(needsStatic3D({ cores: 4 })).toBe(false);
    expect(needsStatic3D({ cores: 2 })).toBe(true);
  });

  it("en móvil dibuja como máximo 30 cuadros por segundo en pantallas de 60 y 120 Hz", () => {
    for (const hz of [60, 120]) {
      const gate = createFrameGate(30);
      let drawn = 0;
      for (let i = 0; i < hz; i++) if (gate.next((i * 1000) / hz) !== null) drawn++;
      expect(drawn).toBe(30);
    }
  });

  it("tras una pausa no salta en la animación", () => {
    const gate = createFrameGate(null);
    gate.next(0);
    expect(gate.next(16)).toBeCloseTo(0.016);
    expect(gate.next(5000)).toBe(0.05);
    gate.reset();
    expect(gate.next(9000)).toBe(0);
  });
});
