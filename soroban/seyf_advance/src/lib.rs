//! `seyf_advance`: adelanto del rendimiento de un vault USDC de DeFindex.
//!
//! El contrato funciona como escrow: custodia las acciones del vault del
//! usuario, que siguen rindiendo, y le adelanta hoy en USDC el rendimiento de
//! un plazo. El USDC del adelanto sale de la tesorería del propio contrato
//! (su saldo de USDC), nunca del vault ni del capital del usuario. Las acciones
//! quedan bloqueadas hasta que su rendimiento cubre el adelanto; entonces se
//! retira del vault exactamente ese rendimiento hacia la tesorería y el usuario
//! recupera su principal completo. Si repaga antes, recupera todas sus acciones.
//! También puede cerrar cuando quiera con `close_with_shares`: la tesorería se
//! queda con acciones que valen el adelanto y el usuario recupera el resto.
//!
//! Vencimiento (opcional, `expiry_grace_days`): pasado el plazo más los días de
//! gracia, cualquiera puede cerrar la posición del mismo modo con
//! `settle_expired`. En 0 no hay vencimiento. El usuario acepta los días de
//! gracia al firmar `open_advance` y quedan fijos en su posición.
//!
//! La tesorería es el saldo de USDC del contrato: la fondea cualquiera con
//! `fund_treasury` y solo el admin la retira con `withdraw_treasury`. Las
//! acciones bloqueadas son otro token (el del vault) y nunca salen por ahí. Las
//! acciones que la tesorería cobra al cerrar se cuentan aparte de las bloqueadas.
//! Todo es USDC sobre USDC: sin oráculo ni liquidaciones. Spec: sección 5 del
//! plan de HackMeridian.

#![no_std]

mod error;
mod events;
mod storage;
mod vault;

#[cfg(test)]
mod test;

use soroban_sdk::{contract, contractimpl, token::TokenClient, vec, Address, Env};

pub use crate::error::Error;
pub use crate::storage::{Params, Position};
use crate::events::*;
use crate::vault::VaultClient;

const BPS: i128 = 10_000;
const DAYS_PER_YEAR: i128 = 365;
const SECONDS_PER_DAY: u64 = 86_400;

#[contract]
pub struct SeyfAdvance;

#[contractimpl]
impl SeyfAdvance {
    pub fn __constructor(
        e: Env,
        admin: Address,
        vault: Address,
        asset: Address,
        params: Params,
    ) -> Result<(), Error> {
        // Las acciones bloqueadas no pueden ser el mismo token que la tesorería.
        if vault == asset {
            return Err(Error::InvalidParams);
        }
        storage::set_params(&e, &params)?;
        storage::set_admin(&e, &admin);
        e.storage().instance().set(&storage::DataKey::Vault, &vault);
        e.storage().instance().set(&storage::DataKey::Asset, &asset);
        storage::set_paused(&e, false);
        storage::set_outstanding(&e, 0);
        storage::bump_instance(&e);
        Ok(())
    }

    // ---------------------------------------------------------------- usuario

    /// Valor de `shares` en el vault y adelanto para `term_days`, con todos
    /// los topes aplicados. Falla con el mismo error que fallaría `open_advance`.
    pub fn quote(e: Env, shares: i128, term_days: u32) -> Result<(i128, i128), Error> {
        Self::compute_advance(&e, shares, term_days)
    }

    /// Bloquea `shares` del vault en el contrato y paga el adelanto en USDC
    /// desde la tesorería. Es lo único que frena la pausa.
    ///
    /// El usuario firma las condiciones: el adelanto entre `min_advance` y
    /// `max_advance`, y los días de gracia (`grace_days`, 0 = sin vencimiento),
    /// que deben ser los vigentes en `params`.
    pub fn open_advance(
        e: Env,
        user: Address,
        shares: i128,
        term_days: u32,
        min_advance: i128,
        max_advance: i128,
        grace_days: u32,
    ) -> Result<i128, Error> {
        user.require_auth();
        storage::bump_instance(&e);

        if storage::is_paused(&e) {
            return Err(Error::Paused);
        }
        let params = storage::params(&e);
        if params.allowlist_on && !storage::is_allowed(&e, &user) {
            return Err(Error::NotAllowed);
        }
        if grace_days != params.expiry_grace_days {
            return Err(Error::GraceMismatch);
        }
        if storage::position(&e, &user).is_some() {
            return Err(Error::PositionExists);
        }

        let (value, advance) = Self::compute_advance(&e, shares, term_days)?;
        if advance <= 0 || advance < min_advance {
            return Err(Error::AdvanceBelowMin);
        }
        if advance > max_advance {
            return Err(Error::AdvanceAboveMax);
        }

        let asset = TokenClient::new(&e, &storage::asset(&e));
        let this = e.current_contract_address();
        if asset.balance(&this) < advance {
            return Err(Error::InsufficientTreasury);
        }

        let now = e.ledger().timestamp();
        let expected_unlock_at = add_days(now, term_days)?;
        let expires_at = if grace_days == 0 {
            0
        } else {
            add_days(expected_unlock_at, grace_days)?
        };

        // Efectos antes de las transferencias.
        let outstanding = storage::outstanding(&e)
            .checked_add(advance)
            .ok_or(Error::MathOverflow)?;
        storage::set_outstanding(&e, outstanding);
        storage::set_position(
            &e,
            &user,
            &Position {
                shares,
                value_at_open: value,
                advance,
                opened_at: now,
                expected_unlock_at,
                expires_at,
                max_recovery_bps: params.max_advance_bps,
            },
        );

        VaultClient::new(&e, &storage::vault(&e)).transfer(&user, &this, &shares);
        asset.transfer(&this, &user, &advance);

        AdvanceOpened {
            user,
            shares,
            value,
            advance,
            expected_unlock_at,
        }
        .publish(&e);
        Ok(advance)
    }

    /// Devuelve el adelanto en USDC a la tesorería y recupera todas las
    /// acciones. Funciona también en pausa.
    pub fn repay(e: Env, user: Address) -> Result<(), Error> {
        user.require_auth();
        storage::bump_instance(&e);

        let position = storage::position(&e, &user).ok_or(Error::NoPosition)?;
        Self::close_position(&e, &user, position.advance)?;

        let this = e.current_contract_address();
        TokenClient::new(&e, &storage::asset(&e)).transfer(&user, &this, &position.advance);
        VaultClient::new(&e, &storage::vault(&e)).transfer(&this, &user, &position.shares);

        AdvanceRepaid {
            user,
            advance: position.advance,
        }
        .publish(&e);
        Ok(())
    }

    /// Cierra una posición cuyo rendimiento ya cubre el adelanto. Cualquiera
    /// puede llamarla, también en pausa.
    ///
    /// Retira del vault las acciones que valen el adelanto (el rendimiento
    /// generado) hacia la tesorería y devuelve el resto al usuario: su
    /// principal completo más el rendimiento sobrante. Si el rendimiento aún no
    /// alcanza, las acciones siguen bloqueadas.
    pub fn settle(e: Env, user: Address) -> Result<(), Error> {
        storage::bump_instance(&e);

        let position = storage::position(&e, &user).ok_or(Error::NoPosition)?;
        let vault = VaultClient::new(&e, &storage::vault(&e));
        let shares = position.shares;
        let advance = position.advance;
        let value_now = Self::vault_value(&vault, shares)?;

        // Desbloqueo por rendimiento: V_now >= V_open + A.
        let unlock_value = position
            .value_at_open
            .checked_add(advance)
            .ok_or(Error::MathOverflow)?;
        if value_now < unlock_value {
            return Err(Error::YieldNotCovered);
        }
        Self::close_position(&e, &user, advance)?;

        // s_redeem = ceil(A * s / V_now), a favor de la tesorería. Como
        // V_now >= V_open + A > A, siempre es un retiro parcial.
        let shares_redeemed = mul_div_ceil(advance, shares, value_now)?.min(shares);

        let this = e.current_contract_address();
        // El USDC retirado se queda en el contrato: vuelve a la tesorería.
        let received = vault
            .withdraw(&shares_redeemed, &vec![&e, advance], &this)
            .get(0)
            .ok_or(Error::InvalidVaultValue)?;

        let shares_returned = shares
            .checked_sub(shares_redeemed)
            .ok_or(Error::MathOverflow)?;
        if shares_returned > 0 {
            vault.transfer(&this, &user, &shares_returned);
        }

        AdvanceSettled {
            user,
            shares_redeemed,
            shares_returned,
            recovered: received,
        }
        .publish(&e);
        Ok(())
    }

    /// Cierra la posición pagando el adelanto con sus propias acciones, sin
    /// esperar al rendimiento ni mover USDC. Funciona también en pausa.
    ///
    /// La tesorería se queda con las acciones que hoy valen el adelanto y el
    /// usuario recupera el resto. Falla si tomaría más de `max_shares_kept`.
    /// Devuelve las acciones que se quedó la tesorería.
    pub fn close_with_shares(
        e: Env,
        user: Address,
        max_shares_kept: i128,
    ) -> Result<i128, Error> {
        user.require_auth();
        storage::bump_instance(&e);
        let position = storage::position(&e, &user).ok_or(Error::NoPosition)?;
        Self::recover_with_shares(&e, user, position, Some(max_shares_kept))
    }

    /// Igual que `close_with_shares`, para una posición vencida. Cualquiera
    /// puede llamarla. Solo procede si la posición se abrió con vencimiento.
    pub fn settle_expired(e: Env, user: Address) -> Result<i128, Error> {
        storage::bump_instance(&e);
        let position = storage::position(&e, &user).ok_or(Error::NoPosition)?;
        if position.expires_at == 0 || e.ledger().timestamp() < position.expires_at {
            return Err(Error::NotExpired);
        }
        Self::recover_with_shares(&e, user, position, None)
    }

    // -------------------------------------------------------------- tesorería

    /// Aporta `amount` USDC de `from` a la tesorería. Cualquiera puede fondear.
    pub fn fund_treasury(e: Env, from: Address, amount: i128) -> Result<(), Error> {
        from.require_auth();
        storage::bump_instance(&e);
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        TokenClient::new(&e, &storage::asset(&e)).transfer(
            &from,
            &e.current_contract_address(),
            &amount,
        );
        TreasuryFunded { from, amount }.publish(&e);
        Ok(())
    }

    /// Retira `amount` USDC del saldo libre de la tesorería hacia `to`. Solo el
    /// admin. Mueve únicamente USDC: las acciones bloqueadas no salen por aquí.
    pub fn withdraw_treasury(e: Env, to: Address, amount: i128) -> Result<(), Error> {
        Self::require_admin(&e);
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        let asset = TokenClient::new(&e, &storage::asset(&e));
        let this = e.current_contract_address();
        if asset.balance(&this) < amount {
            return Err(Error::InsufficientTreasury);
        }
        asset.transfer(&this, &to, &amount);
        TreasuryWithdrawn { to, amount }.publish(&e);
        Ok(())
    }

    /// Canjea en el vault acciones de la tesorería; el USDC se queda en ella.
    /// Solo el admin. Falla si se recibiría menos de `min_received`.
    pub fn redeem_treasury_shares(
        e: Env,
        shares: i128,
        min_received: i128,
    ) -> Result<i128, Error> {
        Self::require_admin(&e);
        Self::take_treasury_shares(&e, shares)?;
        let received = VaultClient::new(&e, &storage::vault(&e))
            .withdraw(
                &shares,
                &vec![&e, min_received],
                &e.current_contract_address(),
            )
            .get(0)
            .ok_or(Error::InvalidVaultValue)?;
        TreasurySharesRedeemed { shares, received }.publish(&e);
        Ok(received)
    }

    /// Envía a `to` acciones de la tesorería, sin pasar por el vault. Solo el
    /// admin. Las acciones bloqueadas de los usuarios no salen por aquí.
    pub fn withdraw_treasury_shares(e: Env, to: Address, shares: i128) -> Result<(), Error> {
        Self::require_admin(&e);
        Self::take_treasury_shares(&e, shares)?;
        VaultClient::new(&e, &storage::vault(&e)).transfer(
            &e.current_contract_address(),
            &to,
            &shares,
        );
        TreasurySharesWithdrawn { to, shares }.publish(&e);
        Ok(())
    }

    // ------------------------------------------------------------------ admin

    pub fn set_params(e: Env, params: Params) -> Result<(), Error> {
        Self::require_admin(&e);
        storage::set_params(&e, &params)?;
        ParamsUpdated { params }.publish(&e);
        Ok(())
    }

    pub fn pause(e: Env) {
        let admin = Self::require_admin(&e);
        storage::set_paused(&e, true);
        ContractPaused { admin }.publish(&e);
    }

    pub fn unpause(e: Env) {
        let admin = Self::require_admin(&e);
        storage::set_paused(&e, false);
        ContractUnpaused { admin }.publish(&e);
    }

    pub fn set_allowed(e: Env, user: Address, allowed: bool) {
        Self::require_admin(&e);
        storage::set_allowed(&e, &user, allowed);
        AllowedSet { user, allowed }.publish(&e);
    }

    /// Primer paso del cambio de admin: el admin actual propone al nuevo.
    pub fn propose_admin(e: Env, new_admin: Address) {
        let current = Self::require_admin(&e);
        storage::set_pending_admin(&e, &new_admin);
        AdminProposed {
            current,
            proposed: new_admin,
        }
        .publish(&e);
    }

    /// Segundo paso: el admin propuesto acepta con su firma.
    pub fn accept_admin(e: Env) -> Result<(), Error> {
        storage::bump_instance(&e);
        let pending = storage::pending_admin(&e).ok_or(Error::NoPendingAdmin)?;
        pending.require_auth();
        let previous = storage::admin(&e);
        storage::set_admin(&e, &pending);
        storage::clear_pending_admin(&e);
        AdminChanged {
            previous,
            admin: pending,
        }
        .publish(&e);
        Ok(())
    }

    // ---------------------------------------------------------------- lectura

    pub fn position(e: Env, user: Address) -> Option<Position> {
        storage::position(&e, &user)
    }

    /// Valor actual de la posición y el valor que debe alcanzar para liberarse.
    pub fn unlock_status(e: Env, user: Address) -> Result<(i128, i128), Error> {
        let position = storage::position(&e, &user).ok_or(Error::NoPosition)?;
        let vault = VaultClient::new(&e, &storage::vault(&e));
        let value_now = Self::vault_value(&vault, position.shares)?;
        let unlock_value = position
            .value_at_open
            .checked_add(position.advance)
            .ok_or(Error::MathOverflow)?;
        Ok((value_now, unlock_value))
    }

    pub fn outstanding(e: Env) -> i128 {
        storage::outstanding(&e)
    }

    /// Saldo libre de la tesorería: el USDC del contrato, que es lo único que
    /// pueden pagar los adelantos y retirar el admin.
    pub fn treasury(e: Env) -> i128 {
        TokenClient::new(&e, &storage::asset(&e)).balance(&e.current_contract_address())
    }

    /// Acciones del vault que son de la tesorería (cobradas al cerrar).
    pub fn treasury_shares(e: Env) -> i128 {
        storage::treasury_shares(&e)
    }

    pub fn params(e: Env) -> Params {
        storage::params(&e)
    }

    pub fn is_paused(e: Env) -> bool {
        storage::is_paused(&e)
    }

    pub fn is_allowed(e: Env, user: Address) -> bool {
        storage::is_allowed(&e, &user)
    }

    pub fn admin(e: Env) -> Address {
        storage::admin(&e)
    }

    pub fn vault(e: Env) -> Address {
        storage::vault(&e)
    }

    pub fn asset(e: Env) -> Address {
        storage::asset(&e)
    }
}

impl SeyfAdvance {
    fn require_admin(e: &Env) -> Address {
        let admin = storage::admin(e);
        admin.require_auth();
        storage::bump_instance(e);
        admin
    }

    /// Borra la posición y descuenta su adelanto de `Outstanding`.
    fn close_position(e: &Env, user: &Address, advance: i128) -> Result<(), Error> {
        let outstanding = storage::outstanding(e)
            .checked_sub(advance)
            .ok_or(Error::MathOverflow)?;
        storage::set_outstanding(e, outstanding);
        storage::remove_position(e, user);
        Ok(())
    }

    /// Cierra `position` cobrando el adelanto en acciones. No canjea nada en el
    /// vault ni mueve USDC: basta con que el token de acciones funcione.
    fn recover_with_shares(
        e: &Env,
        user: Address,
        position: Position,
        max_shares_kept: Option<i128>,
    ) -> Result<i128, Error> {
        let vault = VaultClient::new(e, &storage::vault(e));
        let Position {
            shares, advance, ..
        } = position;
        let value_now = Self::vault_value(&vault, shares)?;
        if value_now == 0 {
            return Err(Error::InvalidVaultValue);
        }

        // s_kept = ceil(A * s / V_now), con el tope fijado al abrir.
        let shares_kept = mul_div_ceil(advance, shares, value_now)?;
        let cap = mul_div_floor(shares, position.max_recovery_bps as i128, BPS)?;
        if shares_kept > cap || max_shares_kept.is_some_and(|max| shares_kept > max) {
            return Err(Error::RecoveryAboveMax);
        }
        let shares_returned = shares
            .checked_sub(shares_kept)
            .ok_or(Error::MathOverflow)?;

        Self::close_position(e, &user, advance)?;
        let treasury_shares = storage::treasury_shares(e)
            .checked_add(shares_kept)
            .ok_or(Error::MathOverflow)?;
        storage::set_treasury_shares(e, treasury_shares);

        if shares_returned > 0 {
            vault.transfer(&e.current_contract_address(), &user, &shares_returned);
        }
        AdvanceClosedWithShares {
            user,
            advance,
            shares_kept,
            shares_returned,
            expired: max_shares_kept.is_none(),
        }
        .publish(e);
        Ok(shares_kept)
    }

    /// Descuenta `shares` de las acciones de la tesorería antes de moverlas.
    fn take_treasury_shares(e: &Env, shares: i128) -> Result<(), Error> {
        if shares <= 0 {
            return Err(Error::InvalidAmount);
        }
        let available = storage::treasury_shares(e);
        if shares > available {
            return Err(Error::InsufficientTreasuryShares);
        }
        let left = available.checked_sub(shares).ok_or(Error::MathOverflow)?;
        storage::set_treasury_shares(e, left);
        Ok(())
    }

    /// V = vault.get_asset_amounts_per_shares(s)[0]. El vault es de un solo activo.
    fn vault_value(vault: &VaultClient, shares: i128) -> Result<i128, Error> {
        let amounts = vault.get_asset_amounts_per_shares(&shares);
        if amounts.len() != 1 {
            return Err(Error::InvalidVaultValue);
        }
        let value = amounts.get(0).ok_or(Error::InvalidVaultValue)?;
        if value < 0 {
            return Err(Error::InvalidVaultValue);
        }
        Ok(value)
    }

    fn compute_advance(e: &Env, shares: i128, term_days: u32) -> Result<(i128, i128), Error> {
        if shares <= 0 {
            return Err(Error::ZeroShares);
        }
        let params = storage::params(e);
        if term_days < params.min_term_days || term_days > params.max_term_days {
            return Err(Error::TermOutOfRange);
        }

        let vault = VaultClient::new(e, &storage::vault(e));
        let value = Self::vault_value(&vault, shares)?;

        if value > params.max_locked_value {
            return Err(Error::ExceedsLockedValueCap);
        }

        // A = floor(V * apy_bps * d / (10_000 * 365)), redondeo a favor del protocolo.
        let rate = (params.apy_bps as i128)
            .checked_mul(term_days as i128)
            .ok_or(Error::MathOverflow)?;
        let advance = mul_div_floor(value, rate, BPS * DAYS_PER_YEAR)?;

        let ltv_cap = mul_div_floor(value, params.max_advance_bps as i128, BPS)?;
        if advance > ltv_cap {
            return Err(Error::ExceedsLtv);
        }
        if advance > params.per_user_cap {
            return Err(Error::ExceedsUserCap);
        }
        // El tope total cubre lo adelantado y lo cobrado en acciones que la
        // tesorería aún no canjea: `global_cap` acota toda su exposición.
        let treasury_shares = storage::treasury_shares(e);
        let in_shares = if treasury_shares > 0 {
            Self::vault_value(&vault, treasury_shares)?
        } else {
            0
        };
        let exposure = storage::outstanding(e)
            .checked_add(in_shares)
            .and_then(|x| x.checked_add(advance))
            .ok_or(Error::MathOverflow)?;
        if exposure > params.global_cap {
            return Err(Error::ExceedsGlobalCap);
        }
        Ok((value, advance))
    }
}

fn add_days(from: u64, days: u32) -> Result<u64, Error> {
    (days as u64)
        .checked_mul(SECONDS_PER_DAY)
        .and_then(|t| from.checked_add(t))
        .ok_or(Error::MathOverflow)
}

fn mul_div_floor(a: i128, b: i128, c: i128) -> Result<i128, Error> {
    a.checked_mul(b)
        .and_then(|n| n.checked_div(c))
        .ok_or(Error::MathOverflow)
}

/// ceil(a * b / c) para a, b >= 0 y c > 0.
fn mul_div_ceil(a: i128, b: i128, c: i128) -> Result<i128, Error> {
    let n = a.checked_mul(b).ok_or(Error::MathOverflow)?;
    let q = n.checked_div(c).ok_or(Error::MathOverflow)?;
    if n.checked_rem(c).ok_or(Error::MathOverflow)? == 0 {
        Ok(q)
    } else {
        q.checked_add(1).ok_or(Error::MathOverflow)
    }
}
