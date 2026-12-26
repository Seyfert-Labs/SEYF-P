import { describe, expect, it } from "vitest";
import { needsStatic3D } from "../webgl";

describe("3D o imagen fija según el equipo", () => {
  it("en móvil siempre es imagen fija, aunque el teléfono sea potente", () => {
    expect(needsStatic3D({ mobile: true, cores: 8, memory: 8 })).toBe(true);
  });

  it("también con movimiento reducido o en computadoras modestas", () => {
    expect(needsStatic3D({ cores: 16, memory: 8, reducedMotion: true })).toBe(true);
    expect(needsStatic3D({ cores: 8, memory: 4 })).toBe(true);
    expect(needsStatic3D({ cores: 4, memory: 8 })).toBe(true);
    expect(needsStatic3D({ cores: 8, memory: 8 })).toBe(false);
  });

  it("sin dato de memoria (Safari), 4 núcleos no cuentan como modesto", () => {
    expect(needsStatic3D({ cores: 4 })).toBe(false);
    expect(needsStatic3D({ cores: 2 })).toBe(true);
  });
});
