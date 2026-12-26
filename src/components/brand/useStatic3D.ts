"use client";

import { useSyncExternalStore } from "react";
import { shouldUseStatic3D } from "@/lib/perf/webgl";

const subscribe = () => () => {};

/** `null` en el servidor y al hidratar: ahí todavía no se conoce el equipo. */
export function useStatic3D(): boolean | null {
  return useSyncExternalStore<boolean | null>(subscribe, shouldUseStatic3D, () => null);
}
