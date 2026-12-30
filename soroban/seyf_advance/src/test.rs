extern crate std;

use soroban_sdk::{
    contract, contractimpl, contracttype,
    testutils::{
        Address as _, AuthorizedFunction, AuthorizedInvocation, Events as _, IssuerFlags, Ledger as _,
        StellarAssetIssuer,
    },
    token::{StellarAssetClient, TokenClient},
    vec, Address, Env, Event, IntoVal, Symbol, Vec,
};

use crate::events::{AdvanceClosedWithShares, TreasuryFunded, TreasuryWithdrawn};
use crate::{Error, Params, SeyfAdvance, SeyfAdvanceClient};

// ------------------------------------------------------------- vault simulado
//
// Reproduce lo que usa el contrato del vault de DeFindex: acciones SEP-41,
// valor por acción = activos del vault * acciones / supply, y `withdraw` que
// quema acciones de `from`, respeta `min_amounts_out` y le paga en el activo.

#[contracttype]
enum MockKey {
    Asset,
    Supply,
    Balance(Address),
    Illiquid,
}

#[contract]
pub struct MockVault;

#[contractimpl]
impl MockVault {
    pub fn __constructor(e: Env, asset: Address) {
        e.storage().instance().set(&MockKey::Asset, &asset);
    }

    pub fn deposit(e: Env, from: Address, amount: i128) -> i128 {
        from.require_auth();
        let total = Self::total_assets(&e);
        let supply = Self::total_supply(e.clone());
        let shares = if supply == 0 { amount } else { amount * supply / total };
        Self::token(&e).transfer(&from, &e.current_contract_address(), &amount);
        Self::set_balance(&e, &from, Self::balance(e.clone(), from.clone()) + shares);
        e.storage().instance().set(&MockKey::Supply, &(supply + shares));
        shares
    }

    pub fn get_asset_amounts_per_shares(e: Env, vault_shares: i128) -> Vec<i128> {
        let supply = Self::total_supply(e.clone());
        let value = if supply == 0 { 0 } else { Self::total_assets(&e) * vault_shares / supply };
        vec![&e, value]
    }

    pub fn withdraw(
        e: Env,
        withdraw_shares: i128,
        min_amounts_out: Vec<i128>,
        from: Address,
    ) -> Vec<i128> {
        from.require_auth();
        let illiquid = e.storage().instance().get(&MockKey::Illiquid).unwrap_or(false);
        assert!(!illiquid, "sin liquidez");
        let supply = Self::total_supply(e.clone());
        let amount = Self::total_assets(&e) * withdraw_shares / supply;
        assert!(amount >= min_amounts_out.get(0).unwrap(), "InsufficientOutputAmount");
        let balance = Self::balance(e.clone(), from.clone());
        assert!(balance >= withdraw_shares, "insufficient shares");
        Self::set_balance(&e, &from, balance - withdraw_shares);
        e.storage().instance().set(&MockKey::Supply, &(supply - withdraw_shares));
        Self::token(&e).transfer(&e.current_contract_address(), &from, &amount);
        vec![&e, amount]
    }

    pub fn transfer(e: Env, from: Address, to: Address, amount: i128) {
        from.require_auth();
        let from_balance = Self::balance(e.clone(), from.clone());
        assert!(from_balance >= amount, "insufficient shares");
        Self::set_balance(&e, &from, from_balance - amount);
        Self::set_balance(&e, &to, Self::balance(e.clone(), to.clone()) + amount);
    }

    pub fn balance(e: Env, id: Address) -> i128 {
        e.storage().persistent().get(&MockKey::Balance(id)).unwrap_or(0)
    }

    pub fn total_supply(e: Env) -> i128 {
        e.storage().instance().get(&MockKey::Supply).unwrap_or(0)
    }

    /// Simula que la estrategia no tiene liquidez para retiros.
    pub fn set_illiquid(e: Env, illiquid: bool) {
        e.storage().instance().set(&MockKey::Illiquid, &illiquid);
    }

    /// Simula una pérdida en la estrategia: saca activos del vault.
    pub fn drain(e: Env, to: Address, amount: i128) {
        Self::token(&e).transfer(&e.current_contract_address(), &to, &amount);
    }
}

impl MockVault {
    fn token(e: &Env) -> TokenClient<'_> {
        let asset: Address = e.storage().instance().get(&MockKey::Asset).unwrap();
        TokenClient::new(e, &asset)
    }

    fn total_assets(e: &Env) -> i128 {
        Self::token(e).balance(&e.current_contract_address())
    }

    fn set_balance(e: &Env, id: &Address, amount: i128) {
        e.storage().persistent().set(&MockKey::Balance(id.clone()), &amount);
    }
}

// ------------------------------------------------------------------- entorno

const USDC: i128 = 10_000_000; // 7 decimales
const TREASURY: i128 = 50 * USDC;

struct Setup<'a> {
    e: Env,
    admin: Address,
    usdc: TokenClient<'a>,
    usdc_admin: StellarAssetClient<'a>,
    issuer: StellarAssetIssuer,
    vault: MockVaultClient<'a>,
    advance: SeyfAdvanceClient<'a>,
    users: std::vec::Vec<Address>,
    /// USDC aportado a la tesorería menos lo retirado por el admin.
    net_funded: i128,
}

fn default_params() -> Params {
    Params {
        apy_bps: 800,
        max_advance_bps: 500,
        min_term_days: 30,
        max_term_days: 365,
        per_user_cap: 10 * USDC,
        global_cap: 100 * USDC,
        max_locked_value: 10_000 * USDC,
        expiry_grace_days: 0,
        allowlist_on: true,
    }
}

impl<'a> Setup<'a> {
    fn new() -> Self {
        let e = Env::default();
        e.mock_all_auths();
        e.ledger().set_timestamp(1_000_000);

        let admin = Address::generate(&e);
        let sac = e.register_stellar_asset_contract_v2(Address::generate(&e));
        let usdc = TokenClient::new(&e, &sac.address());
        let usdc_admin = StellarAssetClient::new(&e, &sac.address());

        let vault_id = e.register(MockVault, (sac.address(),));
        let vault = MockVaultClient::new(&e, &vault_id);

        let advance_id = e.register(
            SeyfAdvance,
            (admin.clone(), vault_id.clone(), sac.address(), default_params()),
        );
        let advance = SeyfAdvanceClient::new(&e, &advance_id);

        let mut s = Setup {
            e,
            admin,
            usdc,
            usdc_admin,
            issuer: sac.issuer(),
            vault,
            advance,
            users: std::vec::Vec::new(),
            net_funded: 0,
        };
        // Tesorería con 50 USDC aportados por un tercero.
        s.fund(TREASURY);
        s
    }

    /// Un tercero aporta `amount` USDC a la tesorería.
    fn fund(&mut self, amount: i128) -> Address {
        let funder = Address::generate(&self.e);
        self.usdc_admin.mint(&funder, &amount);
        self.advance.fund_treasury(&funder, &amount);
        self.net_funded += amount;
        funder
    }

    /// El admin retira `amount` USDC de la tesorería.
    fn withdraw(&mut self, amount: i128) -> Address {
        let to = Address::generate(&self.e);
        self.advance.withdraw_treasury(&to, &amount);
        self.net_funded -= amount;
        to
    }

    /// Usuario aprobado con `deposit` USDC depositados en el vault.
    fn user(&mut self, deposit: i128) -> (Address, i128) {
        let user = Address::generate(&self.e);
        self.usdc_admin.mint(&user, &deposit);
        let shares = self.vault.deposit(&user, &deposit);
        self.advance.set_allowed(&user, &true);
        self.users.push(user.clone());
        (user, shares)
    }

    /// Simula rendimiento del vault.
    fn accrue(&self, amount: i128) {
        self.usdc_admin.mint(&self.vault.address, &amount);
    }

    fn value_of(&self, shares: i128) -> i128 {
        self.vault.get_asset_amounts_per_shares(&shares).get(0).unwrap()
    }

    /// Invariantes de la tesorería y las posiciones.
    fn check_invariants(&self) {
        let mut advances = 0i128;
        let mut shares = 0i128;
        for user in &self.users {
            if let Some(p) = self.advance.position(user) {
                advances += p.advance;
                shares += p.shares;
            }
        }
        assert_eq!(self.advance.outstanding(), advances, "Outstanding != suma de adelantos");
        assert_eq!(
            self.vault.balance(&self.advance.address),
            shares + self.advance.treasury_shares(),
            "acciones del contrato != bloqueadas + las de la tesorería"
        );
        // La tesorería es exactamente el USDC del contrato.
        assert_eq!(self.advance.treasury(), self.usdc.balance(&self.advance.address));
        // La tesorería nunca pierde: lo libre más lo adelantado cubre lo aportado.
        // Las acciones cobradas al cerrar cuentan por su valor, salvo el redondeo.
        let in_shares = self.value_of(self.advance.treasury_shares());
        assert!(
            self.advance.treasury() + advances + in_shares + 2 >= self.net_funded,
            "la tesorería perdió USDC"
        );
    }
}

/// A = floor(V * apy_bps * d / (10_000 * 365)).
fn expected_advance(value: i128, apy_bps: u32, days: u32) -> i128 {
    value * apy_bps as i128 * days as i128 / (10_000 * 365)
}

// --------------------------------------------------------------------- tests

#[test]
fn open_advance_pays_from_treasury_and_locks_shares() {
    let mut s = Setup::new();
    let (user, shares) = s.user(100 * USDC);

    let expected = expected_advance(100 * USDC, 800, 90);
    assert_eq!(expected, 19_726_027);
    assert_eq!(s.advance.quote(&shares, &90), (100 * USDC, expected));

    let paid = s.advance.open_advance(&user, &shares, &90, &expected, &i128::MAX, &0);
    assert_eq!(paid, expected);
    assert_eq!(s.usdc.balance(&user), expected);
    assert_eq!(s.advance.treasury(), TREASURY - expected);
    assert_eq!(s.vault.balance(&user), 0);
    assert_eq!(s.vault.balance(&s.advance.address), shares);

    let p = s.advance.position(&user).unwrap();
    assert_eq!(p.shares, shares);
    assert_eq!(p.value_at_open, 100 * USDC);
    assert_eq!(p.advance, expected);
    assert_eq!(p.expected_unlock_at, p.opened_at + 90 * 86_400);
    assert_eq!(s.advance.unlock_status(&user), (100 * USDC, 100 * USDC + expected));
    s.check_invariants();
}

#[test]
fn open_advance_authorizes_user_and_share_transfer() {
    let mut s = Setup::new();
    let (user, shares) = s.user(100 * USDC);

    s.advance.open_advance(&user, &shares, &90, &1, &i128::MAX, &0);

    // El usuario firma la llamada raíz y, dentro del mismo árbol, la
    // transferencia de sus acciones al contrato. El pago del adelanto sale del
    // saldo del propio contrato, así que no pide ninguna otra firma.
    assert_eq!(
        s.e.auths(),
        std::vec![(
            user.clone(),
            AuthorizedInvocation {
                function: AuthorizedFunction::Contract((
                    s.advance.address.clone(),
                    Symbol::new(&s.e, "open_advance"),
                    (user.clone(), shares, 90u32, 1i128, i128::MAX, 0u32).into_val(&s.e),
                )),
                sub_invocations: std::vec![AuthorizedInvocation {
                    function: AuthorizedFunction::Contract((
                        s.vault.address.clone(),
                        Symbol::new(&s.e, "transfer"),
                        (user.clone(), s.advance.address.clone(), shares).into_val(&s.e),
                    )),
                    sub_invocations: std::vec![],
                }],
            }
        )]
    );
}

#[test]
fn open_advance_rejections() {
    let mut s = Setup::new();
    let (user, shares) = s.user(100 * USDC);

    assert_eq!(s.advance.try_open_advance(&user, &shares, &29, &0, &i128::MAX, &0), Err(Ok(Error::TermOutOfRange)));
    assert_eq!(s.advance.try_open_advance(&user, &shares, &366, &0, &i128::MAX, &0), Err(Ok(Error::TermOutOfRange)));
    assert_eq!(s.advance.try_open_advance(&user, &0, &90, &0, &i128::MAX, &0), Err(Ok(Error::ZeroShares)));

    // Tope de LTV: 8% anual a 365 días = 8% > 5%.
    assert_eq!(s.advance.try_open_advance(&user, &shares, &365, &0, &i128::MAX, &0), Err(Ok(Error::ExceedsLtv)));

    let expected = expected_advance(100 * USDC, 800, 90);
    assert_eq!(
        s.advance.try_open_advance(&user, &shares, &90, &(expected + 1), &i128::MAX, &0),
        Err(Ok(Error::AdvanceBelowMin))
    );

    s.advance.pause();
    assert_eq!(s.advance.try_open_advance(&user, &shares, &90, &0, &i128::MAX, &0), Err(Ok(Error::Paused)));
    s.advance.unpause();

    s.advance.set_allowed(&user, &false);
    assert_eq!(s.advance.try_open_advance(&user, &shares, &90, &0, &i128::MAX, &0), Err(Ok(Error::NotAllowed)));
    s.advance.set_allowed(&user, &true);

    s.advance.open_advance(&user, &(shares / 2), &90, &0, &i128::MAX, &0);
    assert_eq!(
        s.advance.try_open_advance(&user, &(shares / 2), &90, &0, &i128::MAX, &0),
        Err(Ok(Error::PositionExists))
    );
    s.check_invariants();
}

#[test]
fn open_advance_caps() {
    let mut s = Setup::new();

    // Tope por usuario: 1000 USDC a 90 días adelantan ~19.7 USDC > 10.
    let (whale, whale_shares) = s.user(1_000 * USDC);
    assert_eq!(
        s.advance.try_open_advance(&whale, &whale_shares, &90, &0, &i128::MAX, &0),
        Err(Ok(Error::ExceedsUserCap))
    );

    let mut p = default_params();
    p.global_cap = 3 * USDC;
    p.per_user_cap = 3 * USDC;
    s.advance.set_params(&p);
    let (a, a_shares) = s.user(100 * USDC);
    let (b, b_shares) = s.user(100 * USDC);
    s.advance.open_advance(&a, &a_shares, &90, &0, &i128::MAX, &0);
    assert_eq!(
        s.advance.try_open_advance(&b, &b_shares, &90, &0, &i128::MAX, &0),
        Err(Ok(Error::ExceedsGlobalCap))
    );
    s.check_invariants();
}

#[test]
fn open_advance_requires_treasury_balance() {
    let mut s = Setup::new();
    let (user, shares) = s.user(100 * USDC);
    let expected = expected_advance(100 * USDC, 800, 90);

    // Falta 1 unidad en la tesorería.
    s.withdraw(TREASURY - expected + 1);
    assert_eq!(s.advance.treasury(), expected - 1);
    assert_eq!(
        s.advance.try_open_advance(&user, &shares, &90, &0, &i128::MAX, &0),
        Err(Ok(Error::InsufficientTreasury))
    );

    // Con el saldo justo ya alcanza y la tesorería queda en cero.
    s.fund(1);
    s.advance.open_advance(&user, &shares, &90, &expected, &i128::MAX, &0);
    assert_eq!(s.advance.treasury(), 0);
    s.check_invariants();
}

#[test]
fn repay_returns_all_shares_and_refills_treasury() {
    let mut s = Setup::new();
    let (user, shares) = s.user(100 * USDC);
    s.advance.open_advance(&user, &shares, &90, &0, &i128::MAX, &0);

    s.advance.repay(&user);
    assert_eq!(s.vault.balance(&user), shares);
    assert_eq!(s.usdc.balance(&user), 0);
    assert_eq!(s.advance.treasury(), TREASURY);
    assert_eq!(s.advance.outstanding(), 0);
    assert_eq!(s.advance.position(&user), None);
    s.check_invariants();

    // No se puede cerrar dos veces.
    assert_eq!(s.advance.try_repay(&user), Err(Ok(Error::NoPosition)));
    assert_eq!(s.advance.try_settle(&user), Err(Ok(Error::NoPosition)));
}

#[test]
fn pause_only_blocks_new_advances() {
    let mut s = Setup::new();
    let (user, shares) = s.user(100 * USDC);
    let (other, other_shares) = s.user(100 * USDC);
    s.advance.open_advance(&user, &shares, &90, &0, &i128::MAX, &0);
    s.advance.pause();

    // Nada nuevo se abre.
    assert_eq!(
        s.advance.try_open_advance(&other, &other_shares, &90, &0, &i128::MAX, &0),
        Err(Ok(Error::Paused))
    );
    // Pero el usuario sale repagando y la tesorería sigue operando.
    s.advance.repay(&user);
    assert_eq!(s.vault.balance(&user), shares);
    assert_eq!(s.advance.treasury(), TREASURY);
    s.fund(USDC);
    s.withdraw(USDC);
    assert_eq!(s.advance.treasury(), TREASURY);
    s.check_invariants();
}

#[test]
fn settle_waits_until_yield_covers_the_advance() {
    let mut s = Setup::new();
    let (user, shares) = s.user(100 * USDC);
    let advance = s.advance.open_advance(&user, &shares, &90, &0, &i128::MAX, &0);

    // El tiempo solo no libera nada: hace falta rendimiento.
    s.e.ledger().set_timestamp(1_000_000 + 400 * 86_400);
    assert_eq!(s.advance.try_settle(&user), Err(Ok(Error::YieldNotCovered)));

    // Falta 1 unidad para cubrir el adelanto.
    s.accrue(advance - 1);
    assert_eq!(s.advance.try_settle(&user), Err(Ok(Error::YieldNotCovered)));

    // Ya lo cubre: cualquiera liquida, también en pausa, sin firmas.
    s.accrue(1);
    s.advance.pause();
    let treasury_before = s.advance.treasury();
    s.advance.settle(&user);
    assert_eq!(s.e.auths(), std::vec![]);

    // La tesorería recupera al menos el adelanto.
    assert!(s.advance.treasury() - treasury_before >= advance);
    // El usuario recupera su principal completo (salvo el redondeo de una acción).
    let returned = s.vault.balance(&user);
    assert!(returned < shares);
    assert!(s.value_of(returned) >= 100 * USDC - 1);
    assert_eq!(s.advance.outstanding(), 0);
    assert_eq!(s.advance.position(&user), None);
    s.check_invariants();

    assert_eq!(s.advance.try_settle(&user), Err(Ok(Error::NoPosition)));
}

#[test]
fn settle_returns_extra_yield_to_user() {
    let mut s = Setup::new();
    let (user, shares) = s.user(100 * USDC);
    let advance = s.advance.open_advance(&user, &shares, &90, &0, &i128::MAX, &0);

    // El vault rinde 10 USDC, más que el adelanto (~1.97 USDC).
    s.accrue(10 * USDC);
    s.advance.settle(&user);

    let returned_value = s.value_of(s.vault.balance(&user));
    // Principal + rendimiento - adelanto, salvo redondeo.
    assert!(returned_value >= 110 * USDC - advance - 2);
    assert!(returned_value <= 110 * USDC - advance);
    s.check_invariants();
}

#[test]
fn vault_loss_keeps_shares_locked_until_repay() {
    let mut s = Setup::new();
    let (user, shares) = s.user(100 * USDC);
    s.advance.open_advance(&user, &shares, &90, &0, &i128::MAX, &0);

    // Pérdida en la estrategia: no se puede liquidar contra el principal.
    let sink = Address::generate(&s.e);
    s.vault.drain(&sink, &(5 * USDC));
    assert_eq!(s.advance.try_settle(&user), Err(Ok(Error::YieldNotCovered)));

    // El usuario puede salir repagando y recupera todas sus acciones.
    s.advance.repay(&user);
    assert_eq!(s.vault.balance(&user), shares);
    s.check_invariants();
}

#[test]
fn admin_only_functions() {
    let s = Setup::new();
    let e = &s.e;

    e.set_auths(&[]);
    assert!(s.advance.try_pause().is_err());
    assert!(s.advance.try_unpause().is_err());
    assert!(s.advance.try_set_params(&default_params()).is_err());
    assert!(s.advance.try_withdraw_treasury(&Address::generate(e), &1).is_err());
    assert!(s.advance.try_set_allowed(&Address::generate(e), &true).is_err());
    assert!(s.advance.try_propose_admin(&Address::generate(e)).is_err());
    assert_eq!(s.advance.treasury(), TREASURY);
}

#[test]
fn fund_treasury_from_anyone() {
    let mut s = Setup::new();
    let funder = s.fund(3 * USDC);
    // `events()` refleja solo la última invocación: se lee antes de otra llamada.
    assert_eq!(
        s.e.events().all().filter_by_contract(&s.advance.address),
        std::vec![TreasuryFunded { from: funder.clone(), amount: 3 * USDC }
            .to_xdr(&s.e, &s.advance.address)]
    );
    assert_eq!(s.advance.treasury(), TREASURY + 3 * USDC);

    // Lo firma quien aporta, junto con la transferencia de su USDC.
    s.usdc_admin.mint(&funder, &USDC);
    s.advance.fund_treasury(&funder, &USDC);
    assert_eq!(
        s.e.auths(),
        std::vec![(
            funder.clone(),
            AuthorizedInvocation {
                function: AuthorizedFunction::Contract((
                    s.advance.address.clone(),
                    Symbol::new(&s.e, "fund_treasury"),
                    (funder.clone(), USDC).into_val(&s.e),
                )),
                sub_invocations: std::vec![AuthorizedInvocation {
                    function: AuthorizedFunction::Contract((
                        s.usdc.address.clone(),
                        Symbol::new(&s.e, "transfer"),
                        (funder.clone(), s.advance.address.clone(), USDC).into_val(&s.e),
                    )),
                    sub_invocations: std::vec![],
                }],
            }
        )]
    );
    s.net_funded += USDC;

    assert_eq!(s.advance.try_fund_treasury(&funder, &0), Err(Ok(Error::InvalidAmount)));
    assert_eq!(s.advance.try_fund_treasury(&funder, &-1), Err(Ok(Error::InvalidAmount)));
    s.check_invariants();
}

#[test]
fn withdraw_treasury_cannot_take_committed_funds() {
    let mut s = Setup::new();
    let (user, shares) = s.user(100 * USDC);
    let advance = s.advance.open_advance(&user, &shares, &90, &0, &i128::MAX, &0);
    let free = TREASURY - advance;
    assert_eq!(s.advance.treasury(), free);

    // Lo adelantado ya no está en la tesorería: solo se retira lo libre.
    let to = Address::generate(&s.e);
    assert_eq!(
        s.advance.try_withdraw_treasury(&to, &(free + 1)),
        Err(Ok(Error::InsufficientTreasury))
    );
    assert_eq!(s.advance.try_withdraw_treasury(&to, &0), Err(Ok(Error::InvalidAmount)));

    let to = s.withdraw(free);
    assert_eq!(
        s.e.events().all().filter_by_contract(&s.advance.address),
        std::vec![TreasuryWithdrawn { to: to.clone(), amount: free }
            .to_xdr(&s.e, &s.advance.address)]
    );
    assert_eq!(s.usdc.balance(&to), free);
    assert_eq!(s.advance.treasury(), 0);
    assert_eq!(
        s.advance.try_withdraw_treasury(&to, &1),
        Err(Ok(Error::InsufficientTreasury))
    );
    s.check_invariants();
}

#[test]
fn locked_shares_never_leave_through_withdraw_treasury() {
    let mut s = Setup::new();
    let (a, a_shares) = s.user(100 * USDC);
    let (b, b_shares) = s.user(100 * USDC);
    let advance_a = s.advance.open_advance(&a, &a_shares, &90, &0, &i128::MAX, &0);
    let advance_b = s.advance.open_advance(&b, &b_shares, &90, &0, &i128::MAX, &0);

    // El admin vacía la tesorería: las acciones bloqueadas se quedan.
    s.withdraw(TREASURY - advance_a - advance_b);
    assert_eq!(s.advance.treasury(), 0);
    assert_eq!(s.vault.balance(&s.advance.address), a_shares + b_shares);
    s.check_invariants();

    // Las dos salidas siguen funcionando con la tesorería vacía.
    s.advance.repay(&a);
    assert_eq!(s.vault.balance(&a), a_shares);
    assert_eq!(s.advance.treasury(), advance_a);

    // El rendimiento cubre de sobra el adelanto de `b`.
    s.accrue(5 * USDC);
    s.advance.settle(&b);
    assert!(s.vault.balance(&b) > 0);
    assert!(s.advance.treasury() >= advance_a + advance_b);
    assert_eq!(s.vault.balance(&s.advance.address), 0);
    s.check_invariants();
}

#[test]
#[should_panic]
fn constructor_rejects_vault_equal_to_asset() {
    let e = Env::default();
    let sac = e.register_stellar_asset_contract_v2(Address::generate(&e));
    e.register(
        SeyfAdvance,
        (Address::generate(&e), sac.address(), sac.address(), default_params()),
    );
}

#[test]
fn set_params_validates() {
    let s = Setup::new();
    let mut p = default_params();
    p.min_term_days = 400;
    assert_eq!(s.advance.try_set_params(&p), Err(Ok(Error::InvalidParams)));
    let mut p = default_params();
    p.max_advance_bps = 0;
    assert_eq!(s.advance.try_set_params(&p), Err(Ok(Error::InvalidParams)));
    let mut p = default_params();
    p.global_cap = p.per_user_cap - 1;
    assert_eq!(s.advance.try_set_params(&p), Err(Ok(Error::InvalidParams)));
}

#[test]
fn two_step_admin_change() {
    let s = Setup::new();
    let new_admin = Address::generate(&s.e);

    assert_eq!(s.advance.try_accept_admin(), Err(Ok(Error::NoPendingAdmin)));
    s.advance.propose_admin(&new_admin);
    assert_eq!(s.advance.admin(), s.admin);
    s.advance.accept_admin();

    // accept_admin la firma el admin propuesto. `auths()` refleja solo la
    // última invocación, así que se lee antes de cualquier otra llamada.
    let auths = s.e.auths();
    assert_eq!(auths.len(), 1);
    assert_eq!(auths[0].0, new_admin);
    assert_eq!(s.advance.admin(), new_admin);
}

// ------------------------------------------- cierre con acciones y vencimiento

const DAY: u64 = 86_400;

/// Parámetros con vencimiento a los 15 días de cumplido el plazo.
fn params_with_grace() -> Params {
    Params { expiry_grace_days: 15, ..default_params() }
}

/// ceil(a * b / c)
fn ceil_div(a: i128, b: i128, c: i128) -> i128 {
    (a * b + c - 1) / c
}

#[test]
fn close_with_shares_without_any_yield() {
    let mut s = Setup::new();
    let (user, shares) = s.user(100 * USDC);
    let advance = s.advance.open_advance(&user, &shares, &90, &0, &i128::MAX, &0);

    // Rendimiento cero: `settle` nunca procede, pero el usuario puede salir.
    s.e.ledger().set_timestamp(1_000_000 + 400 * DAY);
    assert_eq!(s.advance.try_settle(&user), Err(Ok(Error::YieldNotCovered)));

    s.advance.pause(); // la pausa no lo frena
    let kept = s.advance.close_with_shares(&user, &advance);
    assert_eq!(
        s.e.events().all().filter_by_contract(&s.advance.address),
        std::vec![AdvanceClosedWithShares {
            user: user.clone(),
            advance,
            shares_kept: kept,
            shares_returned: shares - kept,
            expired: false,
        }
        .to_xdr(&s.e, &s.advance.address)]
    );
    assert_eq!(kept, advance); // acción a la par
    assert_eq!(s.vault.balance(&user), shares - kept);
    assert_eq!(s.usdc.balance(&user), advance); // conserva el adelanto
    assert_eq!(s.advance.treasury_shares(), kept);
    assert_eq!(s.advance.treasury(), TREASURY - advance);
    assert_eq!(s.advance.outstanding(), 0);
    assert_eq!(s.advance.position(&user), None);
    s.check_invariants();
    assert_eq!(s.advance.try_close_with_shares(&user, &advance), Err(Ok(Error::NoPosition)));
}

#[test]
fn close_with_shares_needs_only_the_user() {
    let mut s = Setup::new();
    let (user, shares) = s.user(100 * USDC);
    s.advance.open_advance(&user, &shares, &90, &0, &i128::MAX, &0);

    s.advance.close_with_shares(&user, &shares);
    assert_eq!(
        s.e.auths(),
        std::vec![(
            user.clone(),
            AuthorizedInvocation {
                function: AuthorizedFunction::Contract((
                    s.advance.address.clone(),
                    Symbol::new(&s.e, "close_with_shares"),
                    (user.clone(), shares).into_val(&s.e),
                )),
                sub_invocations: std::vec![],
            }
        )]
    );

    // Sin su firma no se cierra.
    let (other, other_shares) = s.user(100 * USDC);
    s.advance.open_advance(&other, &other_shares, &90, &0, &i128::MAX, &0);
    s.e.set_auths(&[]);
    assert!(s.advance.try_close_with_shares(&other, &other_shares).is_err());
    assert!(s.advance.position(&other).is_some());
}

#[test]
fn close_with_shares_after_a_loss_or_a_gain() {
    // Tras perder 2 %, el adelanto cuesta más acciones, redondeadas hacia arriba.
    let mut s = Setup::new();
    let (user, shares) = s.user(100 * USDC);
    let advance = s.advance.open_advance(&user, &shares, &90, &0, &i128::MAX, &0);
    s.vault.drain(&Address::generate(&s.e), &(2 * USDC));
    let expected = ceil_div(advance, shares, 98 * USDC);
    assert!(expected > advance);

    // El usuario limita cuántas acciones acepta entregar.
    assert_eq!(
        s.advance.try_close_with_shares(&user, &(expected - 1)),
        Err(Ok(Error::RecoveryAboveMax))
    );
    assert_eq!(s.advance.close_with_shares(&user, &expected), expected);
    assert!(s.value_of(expected) >= advance);
    s.check_invariants();

    // Con ganancia, cuesta menos.
    let mut s = Setup::new();
    let (user, shares) = s.user(100 * USDC);
    let advance = s.advance.open_advance(&user, &shares, &90, &0, &i128::MAX, &0);
    s.accrue(USDC); // menos que el adelanto
    assert_eq!(s.advance.try_settle(&user), Err(Ok(Error::YieldNotCovered)));
    let kept = s.advance.close_with_shares(&user, &shares);
    assert!(kept < advance);
    assert!(s.value_of(kept) >= advance);
    s.check_invariants();
}

#[test]
fn recovery_is_capped_at_the_share_fixed_on_open() {
    let mut s = Setup::new();
    s.advance.set_params(&params_with_grace());
    let (user, shares) = s.user(100 * USDC);
    s.advance.open_advance(&user, &shares, &90, &0, &i128::MAX, &15);
    assert_eq!(s.advance.position(&user).unwrap().max_recovery_bps, 500);

    // Subir el parámetro después no amplía lo que se puede tomar.
    let mut p = params_with_grace();
    p.max_advance_bps = 10_000;
    s.advance.set_params(&p);

    // El vault reporta casi cero: cobrar el adelanto se llevaría el principal.
    s.vault.drain(&Address::generate(&s.e), &(90 * USDC));
    s.e.ledger().set_timestamp(1_000_000 + 200 * DAY);
    assert_eq!(s.advance.try_settle_expired(&user), Err(Ok(Error::RecoveryAboveMax)));
    assert_eq!(
        s.advance.try_close_with_shares(&user, &shares),
        Err(Ok(Error::RecoveryAboveMax))
    );
    s.vault.drain(&Address::generate(&s.e), &(10 * USDC));
    assert_eq!(s.advance.try_settle_expired(&user), Err(Ok(Error::InvalidVaultValue)));

    // `repay` sigue disponible.
    s.advance.repay(&user);
    assert_eq!(s.vault.balance(&user), shares);
}

#[test]
fn positions_without_grace_never_expire() {
    let mut s = Setup::new();
    let (user, shares) = s.user(100 * USDC);
    s.advance.open_advance(&user, &shares, &90, &0, &i128::MAX, &0);
    assert_eq!(s.advance.position(&user).unwrap().expires_at, 0);

    // Activar el vencimiento después no alcanza a la posición abierta.
    s.advance.set_params(&params_with_grace());
    s.e.ledger().set_timestamp(1_000_000 + 3_650 * DAY);
    assert_eq!(s.advance.try_settle_expired(&user), Err(Ok(Error::NotExpired)));
    assert_eq!(
        s.advance.try_settle_expired(&Address::generate(&s.e)),
        Err(Ok(Error::NoPosition))
    );
}

#[test]
fn settle_expired_after_the_grace_period() {
    let mut s = Setup::new();
    s.advance.set_params(&params_with_grace());
    let (user, shares) = s.user(100 * USDC);
    let advance = s.advance.open_advance(&user, &shares, &90, &0, &i128::MAX, &15);
    let expires_at = 1_000_000 + 105 * DAY;
    assert_eq!(s.advance.position(&user).unwrap().expires_at, expires_at);

    // Cambiar los días de gracia no mueve el vencimiento de la posición.
    let mut p = params_with_grace();
    p.expiry_grace_days = 1;
    s.advance.set_params(&p);
    s.e.ledger().set_timestamp(expires_at - 1);
    assert_eq!(s.advance.try_settle_expired(&user), Err(Ok(Error::NotExpired)));

    // En el vencimiento, cualquiera cierra, sin firmas y también en pausa.
    s.e.ledger().set_timestamp(expires_at);
    s.advance.pause();
    let kept = s.advance.settle_expired(&user);
    assert_eq!(s.e.auths(), std::vec![]);
    assert_eq!(kept, advance);
    assert_eq!(s.vault.balance(&user), shares - kept);
    assert_eq!(s.advance.outstanding(), 0);
    s.check_invariants();
}

#[test]
fn open_advance_requires_a_new_quote_when_the_vault_rounds_down() {
    let mut s = Setup::new();
    s.advance.set_params(&Params { apy_bps: 50, ..default_params() });
    let (user, shares) = s.user(21_900_000);
    s.user(28_100_000);
    let (_, quoted) = s.advance.quote(&shares, &30);
    assert_eq!(quoted, 9_000);

    // Una unidad menos en el vault de 5 USDC tras invertir en Blend.
    s.vault.drain(&Address::generate(&s.e), &1);
    assert_eq!(
        s.advance.try_open_advance(&user, &shares, &30, &quoted, &9_045, &0),
        Err(Ok(Error::AdvanceBelowMin))
    );
    assert!(s.advance.position(&user).is_none());
    assert_eq!(s.vault.balance(&user), shares);

    let (value, updated) = s.advance.quote(&shares, &30);
    assert_eq!((value, updated), (shares - 1, 8_999));
    assert_eq!(s.advance.open_advance(&user, &shares, &30, &updated, &9_044, &0), updated);
    assert_eq!(s.usdc.balance(&user), updated);
    s.check_invariants();
}

#[test]
fn open_advance_enforces_the_signed_terms() {
    let mut s = Setup::new();
    let (user, shares) = s.user(100 * USDC);
    let (_, quoted) = s.advance.quote(&shares, &90);

    // El APY sube entre la cotización y la apertura.
    let mut p = params_with_grace();
    p.apy_bps = 1_600;
    s.advance.set_params(&p);
    assert_eq!(
        s.advance.try_open_advance(&user, &shares, &90, &quoted, &quoted, &15),
        Err(Ok(Error::AdvanceAboveMax))
    );

    // Los días de gracia deben ser los que firmó el usuario, en ambos sentidos.
    p.apy_bps = 800;
    s.advance.set_params(&p);
    assert_eq!(
        s.advance.try_open_advance(&user, &shares, &90, &quoted, &quoted, &0),
        Err(Ok(Error::GraceMismatch))
    );
    s.advance.set_params(&default_params());
    assert_eq!(
        s.advance.try_open_advance(&user, &shares, &90, &quoted, &quoted, &15),
        Err(Ok(Error::GraceMismatch))
    );
    assert_eq!(s.advance.open_advance(&user, &shares, &90, &quoted, &quoted, &0), quoted);
}

#[test]
fn locked_value_cap() {
    let mut s = Setup::new();
    let mut p = default_params();
    p.max_locked_value = 100 * USDC;
    s.advance.set_params(&p);
    let (user, shares) = s.user(101 * USDC);
    assert_eq!(s.advance.try_quote(&shares, &90), Err(Ok(Error::ExceedsLockedValueCap)));
    assert_eq!(
        s.advance.try_open_advance(&user, &shares, &90, &0, &i128::MAX, &0),
        Err(Ok(Error::ExceedsLockedValueCap))
    );
    s.advance.open_advance(&user, &(100 * USDC), &90, &0, &i128::MAX, &0);

    p.max_locked_value = 0;
    assert_eq!(s.advance.try_set_params(&p), Err(Ok(Error::InvalidParams)));
}

#[test]
fn exits_when_the_vault_has_no_liquidity() {
    let mut s = Setup::new();
    s.advance.set_params(&params_with_grace());
    let (a, a_shares) = s.user(100 * USDC);
    let (b, b_shares) = s.user(100 * USDC);
    let (c, c_shares) = s.user(100 * USDC);
    for (u, sh) in [(&a, &a_shares), (&b, &b_shares), (&c, &c_shares)] {
        s.advance.open_advance(u, sh, &90, &0, &i128::MAX, &15);
    }
    s.accrue(30 * USDC);
    s.vault.set_illiquid(&true);

    // `settle` necesita retirar del vault; las otras salidas no.
    assert!(s.advance.try_settle(&a).is_err());
    assert!(s.advance.position(&a).is_some());
    s.advance.close_with_shares(&a, &a_shares);
    s.advance.repay(&b);
    s.e.ledger().set_timestamp(1_000_000 + 105 * DAY);
    s.advance.settle_expired(&c);
    s.check_invariants();
}

#[test]
fn exits_when_the_contract_cannot_move_usdc() {
    let mut s = Setup::new();
    s.advance.set_params(&params_with_grace());
    let (a, a_shares) = s.user(100 * USDC);
    let (b, b_shares) = s.user(100 * USDC);
    s.advance.open_advance(&a, &a_shares, &90, &0, &i128::MAX, &15);
    s.advance.open_advance(&b, &b_shares, &90, &0, &i128::MAX, &15);
    s.accrue(20 * USDC);

    s.issuer.set_flag(IssuerFlags::RevocableFlag);
    s.usdc_admin.set_authorized(&s.advance.address, &false);
    assert!(s.advance.try_repay(&a).is_err());
    assert!(s.advance.try_settle(&a).is_err());

    s.advance.close_with_shares(&a, &a_shares);
    s.e.ledger().set_timestamp(1_000_000 + 105 * DAY);
    s.advance.settle_expired(&b);
    assert_eq!(s.advance.outstanding(), 0);

    // El admin también puede sacar lo cobrado sin tocar USDC.
    let to = Address::generate(&s.e);
    let kept = s.advance.treasury_shares();
    s.advance.withdraw_treasury_shares(&to, &kept);
    assert_eq!(s.vault.balance(&to), kept);
    assert_eq!(s.vault.balance(&s.advance.address), 0);
}

#[test]
fn global_cap_covers_shares_held_by_the_treasury() {
    let mut s = Setup::new();
    let mut p = default_params();
    p.per_user_cap = 3 * USDC;
    p.global_cap = 3 * USDC;
    s.advance.set_params(&p);
    let (a, a_shares) = s.user(100 * USDC);
    let (b, b_shares) = s.user(100 * USDC);

    // Abrir y cerrar con acciones no libera el tope: la tesorería sigue expuesta.
    s.advance.open_advance(&a, &a_shares, &90, &0, &i128::MAX, &0);
    let kept = s.advance.close_with_shares(&a, &a_shares);
    assert_eq!(s.advance.outstanding(), 0);
    assert_eq!(
        s.advance.try_open_advance(&b, &b_shares, &90, &0, &i128::MAX, &0),
        Err(Ok(Error::ExceedsGlobalCap))
    );

    // Al canjearlas vuelve el USDC a la tesorería y se libera el tope.
    let before = s.advance.treasury();
    let received = s.advance.redeem_treasury_shares(&kept, &1);
    assert_eq!(s.advance.treasury(), before + received);
    assert_eq!(s.advance.treasury_shares(), 0);
    s.advance.open_advance(&b, &b_shares, &90, &0, &i128::MAX, &0);
    s.check_invariants();
}

#[test]
fn an_expired_position_frees_the_global_cap_after_redeeming() {
    let mut s = Setup::new();
    let mut p = params_with_grace();
    p.per_user_cap = 2 * USDC;
    p.global_cap = 2 * USDC;
    s.advance.set_params(&p);
    let (a, a_shares) = s.user(100 * USDC);
    let (b, b_shares) = s.user(100 * USDC);
    s.advance.open_advance(&a, &a_shares, &90, &0, &i128::MAX, &15);
    let open_b = || s.advance.try_open_advance(&b, &b_shares, &90, &0, &i128::MAX, &15);
    assert_eq!(open_b(), Err(Ok(Error::ExceedsGlobalCap)));

    s.e.ledger().set_timestamp(1_000_000 + 105 * DAY);
    let kept = s.advance.settle_expired(&a);
    s.advance.redeem_treasury_shares(&kept, &1);
    assert!(open_b().is_ok());
    s.check_invariants();
}

#[test]
fn treasury_shares_are_separate_from_locked_shares() {
    let mut s = Setup::new();
    let (a, a_shares) = s.user(100 * USDC);
    let (b, b_shares) = s.user(100 * USDC);
    s.advance.open_advance(&a, &a_shares, &90, &0, &i128::MAX, &0);
    s.advance.open_advance(&b, &b_shares, &90, &0, &i128::MAX, &0);
    let to = Address::generate(&s.e);

    // Sin nada cobrado, el admin no puede mover ninguna acción.
    assert_eq!(
        s.advance.try_withdraw_treasury_shares(&to, &1),
        Err(Ok(Error::InsufficientTreasuryShares))
    );
    let kept = s.advance.close_with_shares(&a, &a_shares);
    for bad in [0, -1] {
        assert_eq!(s.advance.try_redeem_treasury_shares(&bad, &0), Err(Ok(Error::InvalidAmount)));
        assert_eq!(
            s.advance.try_withdraw_treasury_shares(&to, &bad),
            Err(Ok(Error::InvalidAmount))
        );
    }
    assert_eq!(
        s.advance.try_redeem_treasury_shares(&(kept + 1), &0),
        Err(Ok(Error::InsufficientTreasuryShares))
    );
    s.advance.withdraw_treasury_shares(&to, &1);
    s.advance.redeem_treasury_shares(&(kept - 1), &0);
    assert_eq!(s.vault.balance(&s.advance.address), b_shares);
    s.advance.repay(&b);
    assert_eq!(s.vault.balance(&b), b_shares);

    // Solo el admin.
    s.e.set_auths(&[]);
    assert!(s.advance.try_redeem_treasury_shares(&1, &0).is_err());
    assert!(s.advance.try_withdraw_treasury_shares(&to, &1).is_err());
}
