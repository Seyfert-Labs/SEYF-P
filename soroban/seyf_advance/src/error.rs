use soroban_sdk::contracterror;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    Paused = 1,
    NotAllowed = 2,
    PositionExists = 3,
    NoPosition = 4,
    /// El rendimiento de la posición aún no cubre el adelanto.
    YieldNotCovered = 5,
    TermOutOfRange = 6,
    ZeroShares = 7,
    ExceedsLtv = 8,
    ExceedsUserCap = 9,
    ExceedsGlobalCap = 10,
    /// La tesorería del contrato no tiene saldo libre para el adelanto o el retiro.
    InsufficientTreasury = 11,
    AdvanceBelowMin = 12,
    // Fuera de la lista de la spec, necesarios para validar entradas.
    InvalidParams = 13,
    InvalidAmount = 14,
    NoPendingAdmin = 15,
    InvalidVaultValue = 16,
    MathOverflow = 17,
    /// El adelanto superaría el máximo que aceptó el usuario al firmar.
    AdvanceAboveMax = 18,
    /// El valor a bloquear supera el tope por usuario.
    ExceedsLockedValueCap = 19,
    /// Los días de gracia vigentes no son los que aceptó el usuario al firmar.
    GraceMismatch = 20,
    /// La posición no tiene vencimiento o aún no llega.
    NotExpired = 21,
    /// Cobrar el adelanto tomaría más acciones que el máximo de la posición o
    /// que el aceptado por el usuario.
    RecoveryAboveMax = 22,
    /// La tesorería no tiene tantas acciones.
    InsufficientTreasuryShares = 23,
    NotInitialized = 24,
}
