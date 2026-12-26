# Rendimiento de la landing

Objetivo: 60 cuadros por segundo estables al deslizar en un Android de gama media (tareas 5.01 a 5.06).
Aplica a www.seyf.app. La app móvil es otro proyecto y no usa este 3D.

## Qué carga cada equipo

| | Móvil (hasta 880 px o táctil) | Computadora |
| --- | --- | --- |
| Moneda, bóveda y rayo | Imagen fija | 3D, en un solo contexto WebGL. Imagen fija con movimiento reducido, sin WebGL o en equipos modestos |
| Monedas que caen en "Así funciona" | No | Sí, con las mismas excepciones |
| three.js | No se descarga | Se descarga |
| Grano, desenfoques y vidrio esmerilado | No | Sí |
| Video del recorrido | Cada escena se reproduce normal al llegar | El scroll recorre el video |
| Relieves de países | Imagen fija | SVG con inclinación. Imagen fija con las mismas excepciones |

## Dónde está

| Pieza | Qué hace |
| --- | --- |
| `src/lib/perf/webgl.ts` | Decide entre 3D e imagen fija |
| `src/components/brand/BrandObject.tsx` | `BrandImage`: imagen fija, la que usan `/app` y `/boveda`. `BrandObject`: 3D o imagen |
| `src/components/brand/stage3d.ts` | El único contexto WebGL. Dibuja solo mientras algo se mueve |
| `src/app/landing.css`, bloque "móvil ligero" | Quita en móvil los efectos que repintan la pantalla |

## Por qué se quitaron los efectos

El 26 de diciembre se probó la versión con el 3D ya reducido en un Xiaomi 14T: hubo tirones y no llegaba a
60 cuadros por segundo al deslizar. Al medir cada parte por separado, con la GPU emulada por software:

| Prueba | Cuadros por segundo |
| --- | --- |
| Versión publicada | 16 |
| Sin 3D | 15 |
| Sin 3D ni grano | 22 |
| Además, sin manchas de color animadas | 25 |
| Además, sin ningún desenfoque | 34 |

El 3D no era lo que más pesaba al deslizar; lo que más costaba eran los efectos que obligan a rehacer la
pantalla en cada cuadro. El 3D sí causaba pausas de hasta 283 ms al prepararse.

## Antes y después

Deslizando toda la landing en un navegador de escritorio con pantalla de 393 × 852. "Antes" es
www.seyf.app el 26 de diciembre.

| Medida | Antes | Después |
| --- | --- | --- |
| Cuadros por segundo, GPU por software | 15.8 | 38 |
| Uso del hilo principal, procesador limitado a una sexta parte | 53 % | 30 % |
| Contextos WebGL | 1 | 0 |
| JavaScript descargado | 690 KB | 547 KB |

La GPU por software es mucho más lenta que la de un teléfono: sirve para comparar versiones, no para saber
cuántos cuadros por segundo dará un equipo real.

## Prueba en teléfono real (5.06)

En www.seyf.app, 5 minutos: bajar y subir toda la página. Anotar tirones y la temperatura de la batería al
empezar y al terminar.

| Fecha | Equipo | Versión | Resultado |
| --- | --- | --- | --- |
| 26 dic 2026 | Xiaomi 14T | 3D reducido (#153) | Tirones; por debajo de 60 cuadros por segundo al deslizar |
| | Xiaomi 14T | Móvil ligero | Pendiente |

La línea base de la 5.01 se midió en navegador. La versión original no se midió en un teléfono.

## Regenerar las imágenes

- `public/brand/3d/*.webp` (512 × 512): del canvas de cada objeto en la landing, en computadora y ya en
  reposo: `document.querySelector(".hero-obj-coin canvas").toDataURL()`.
- `public/landing/relieve/*.webp` (530 × 540): del SVG `.relief-svg` de cada país, sin `.relief-pulse`.

Si cambia el modelo o el SVG, hay que volver a sacarlas.
