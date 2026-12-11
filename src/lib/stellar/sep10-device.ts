/**
 * Reconoce cuándo la sesión segura falló porque este navegador no puede firmar
 * por la wallet cofirmada de Pollar, para ofrecer "Autoriza este navegador".
 *
 * Pollar lo avisa de dos formas:
 * - con el código `SDK_COSIGN_DEVICE_NOT_ENROLLED`;
 * - sin código: `/v3/tx/sign` responde 502 sin encabezados CORS (el navegador
 *   solo ve "Failed to fetch") y los endpoints que firma Pollar en su servidor
 *   (`sep53/sign`, `sep10/sign`) responden 422 "This wallet is co-signed…".
 *   Visto en mainnet el 10-dic-2026; se resolvió dando de alta el navegador
 *   con la passkey.
 */

/** Pollar dijo explícitamente que este navegador no está dado de alta. */
export function isDeviceNotEnrolledError(message: string): boolean {
  return message.includes('SDK_COSIGN_DEVICE_NOT_ENROLLED')
}

/** La firma no llegó a Pollar o Pollar no respondió (red, CORS o 5xx). */
export function isSignTransportFailure(message: string): boolean {
  return /failed to fetch|networkerror|load failed|bad gateway|\b50[234]\b/i.test(message)
}

/** Pollar no puede firmar en su servidor porque la llave está en el dispositivo del usuario. */
export function isCosignedRefusal(message: string): boolean {
  return /co-?signed/i.test(message)
}

/**
 * `proofError`: error de la prueba de cuenta (`/v3/tx/sign`), o null si no falló.
 * `finalError`: error del último intento (SEP-10 estándar).
 */
export function looksLikeUnenrolledDevice(proofError: string | null, finalError: string): boolean {
  if (isDeviceNotEnrolledError(finalError) || (proofError && isDeviceNotEnrolledError(proofError))) return true
  return proofError !== null && isSignTransportFailure(proofError) && isCosignedRefusal(finalError)
}
