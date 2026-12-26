# Rendimiento del 3D

Cómo se dibujan la moneda, la bóveda y el rayo, cuánto cuestan y cómo medirlos (tareas 5.01 a 5.06).

## Cómo funciona

| Pieza | Qué hace |
| --- | --- |
| `src/components/brand/BrandObject.tsx` | `BrandImage`: imagen fija, la que usan `/app` y `/boveda`. `BrandObject`: 3D en la landing, o la misma imagen si el equipo no conviene |
| `src/components/brand/stage3d.ts` | El único contexto WebGL de la página. Dibuja cada escena y la copia al canvas 2D de quien la pidió |
| `src/components/brand/Brand3D.tsx` | Los tres objetos: entran, se quedan quietos y giran con el dedo |
| `src/components/landing/CoinsLayer.tsx` | Monedas de "Así funciona", con el mismo contexto |
| `src/lib/perf/webgl.ts` | Decide según el equipo: móvil, imagen fija, píxeles y cuadros por segundo |

- **Un solo contexto (5.02).** También comparte luces de entorno, relieve y shaders.
- **Móvil más barato (5.03).** Material estándar sin laca, iridiscencia ni sheen; una luz directa en vez de tres; menos segmentos; `low-power` y hasta 1.25 píxeles por punto. El antialias se queda: sin él los bordes salían dentados, y casi todo el tiempo no se dibuja nada.
- **Dibujo a demanda (5.04).** Los objetos se dibujan en la entrada (1.4 s) y mientras se giran. Ya no flotan. En móvil hay un tope de 30 cuadros por segundo. Fuera de pantalla no se dibuja.
- **Imagen fija (5.05).** En `/app` y `/boveda` siempre. En la landing, con movimiento reducido, sin WebGL o en gama baja (4 GB o 4 núcleos, según lo que informa el navegador). En esos equipos tampoco se montan las monedas que caen, y three.js no se descarga.

## Mediciones en navegador (26 de diciembre de 2026)

Compilación de producción de `meridian` (`b77b324`) contra esta versión, en Brave sin ventana sobre
una Mac. Móvil: 390 × 844, con el procesador limitado a la cuarta parte. **No sustituyen la prueba en un
teléfono real**: la GPU es la de la Mac.

| Landing | Contextos WebGL | Llamadas de dibujo por segundo, en reposo | Con las monedas en pantalla | JavaScript descargado |
| --- | --- | --- | --- | --- |
| Móvil, antes | 6 | 1794 | 2730 | 676 KB |
| Móvil, después | 1 | 0 | 1380 | 688 KB |
| Gama baja, antes | 6 | 1794 | 2730 | 676 KB |
| Gama baja, después | 0 | 0 | 0 | 551 KB |
| Escritorio, antes | 7 | 1800 | 2760 | 676 KB |
| Escritorio, después | 1 | 0 | 2790 | 688 KB |

`/boveda` pasó de 1 contexto y 359 KB de JavaScript a 0 contextos y 231 KB.

El uso del hilo principal en reposo bajó de 19.3 % a 11.3 % en móvil. Con las monedas en pantalla quedó
igual (22.5 % y 24.5 %): ahí pesa el resto de la animación de la landing.

## Prueba en teléfono real (5.01 y 5.06, pendiente)

Con el mismo Android de gama media, primero en la versión anterior y luego en la nueva:

1. Batería arriba de 50 %, sin cargar, brillo a la mitad y 10 minutos en reposo antes de cada ronda.
2. Anotar la temperatura de la batería.
3. Conectar el teléfono y abrir `chrome://inspect` en la computadora. En la página, activar *Rendering → Frame Rendering Stats*.
4. Usar la landing 5 minutos: bajar y subir, y girar los objetos. Anotar FPS y memoria de GPU en el inicio y en "Así funciona".
5. Repetir 5 minutos en `/app`: inicio, ahorro y adelanto.
6. Anotar otra vez la temperatura.

| Equipo y Android | Versión | FPS inicio | FPS monedas | Memoria de GPU | Temperatura antes y después | Tirones |
| --- | --- | --- | --- | --- | --- | --- |
| | Anterior | | | | | |
| | Nueva | | | | | |

## Regenerar las imágenes fijas

`public/brand/3d/*.webp` (512 × 512, fondo transparente) salen del canvas de cada objeto en la landing,
en escritorio y ya en reposo: `document.querySelector(".hero-obj-coin canvas").toDataURL()`. Si cambia el
modelo en `Brand3D.tsx`, hay que volver a sacarlas.
