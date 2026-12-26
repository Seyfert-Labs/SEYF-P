"use client";

/* SEYF — moneda, bóveda y rayo de la marca.
   - BrandImage: imagen fija. Es la que usan las pantallas de la app.
   - BrandObject: en 3D si el equipo puede; si no, la misma imagen fija. Con la
     imagen, three.js ni siquiera se descarga.
   Las imágenes salen del propio 3D: ver docs/perf-3d.md. */
import dynamic from "next/dynamic";
import Image from "next/image";
import React, { useCallback, useState } from "react";
import { useStatic3D } from "./useStatic3D";

export type BrandObjectKind = "coin" | "vault" | "bolt";

const Brand3D = dynamic(() => import("./Brand3D"), { ssr: false });

type Props = { kind: BrandObjectKind; className?: string };

export function BrandImage({ kind, className }: Props) {
  return (
    <div className={className} aria-hidden>
      <Image
        src={`/brand/3d/${kind}.webp`}
        alt=""
        width={512}
        height={512}
        unoptimized
        draggable={false}
        style={{ width: "100%", height: "100%", objectFit: "contain" }}
      />
    </div>
  );
}

export function BrandObject({ kind, className }: Props) {
  const isStatic = useStatic3D();
  const [noWebGL, setNoWebGL] = useState(false);
  const onUnavailable = useCallback(() => setNoWebGL(true), []);
  if (isStatic || noWebGL) return <BrandImage kind={kind} className={className} />;
  return (
    <div className={className} aria-hidden>
      {isStatic === false && <Brand3D kind={kind} onUnavailable={onUnavailable} />}
    </div>
  );
}
