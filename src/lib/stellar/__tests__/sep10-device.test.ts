import { describe, expect, it } from 'vitest'
import { looksLikeUnenrolledDevice } from '@/lib/stellar/sep10-device'

// Mensajes tal como llegaron en mainnet el 10-dic-2026.
const COSIGNED = "This wallet is co-signed: its key is on the user's device, so Pollar cannot sign this proof for it."
const FAILED_FETCH = 'Failed to fetch'

describe('looksLikeUnenrolledDevice', () => {
  it('reconoce el código explícito de Pollar', () => {
    expect(looksLikeUnenrolledDevice(null, 'SDK_COSIGN_DEVICE_NOT_ENROLLED')).toBe(true)
    expect(looksLikeUnenrolledDevice('x SDK_COSIGN_DEVICE_NOT_ENROLLED', 'otro')).toBe(true)
  })

  it('reconoce tx/sign caído (502 sin CORS) más el rechazo de wallet cofirmada', () => {
    expect(looksLikeUnenrolledDevice(FAILED_FETCH, COSIGNED)).toBe(true)
    expect(looksLikeUnenrolledDevice('502 Bad Gateway', COSIGNED)).toBe(true)
    expect(looksLikeUnenrolledDevice('NetworkError when attempting to fetch resource.', COSIGNED)).toBe(true)
    expect(looksLikeUnenrolledDevice('Load failed', COSIGNED)).toBe(true)
  })

  it('no lo marca si la prueba de cuenta no falló por red', () => {
    expect(looksLikeUnenrolledDevice(null, COSIGNED)).toBe(false)
    expect(looksLikeUnenrolledDevice('Cancelaste la firma', COSIGNED)).toBe(false)
    expect(looksLikeUnenrolledDevice('El challenge de sesión no es válido. No se firmó nada.', COSIGNED)).toBe(false)
  })

  it('no lo marca si el último error no es de wallet cofirmada', () => {
    expect(looksLikeUnenrolledDevice(FAILED_FETCH, 'No se pudo iniciar la sesión segura.')).toBe(false)
    expect(looksLikeUnenrolledDevice(FAILED_FETCH, 'La red del challenge no coincide con la configurada. No se firmó nada.')).toBe(false)
  })
})
