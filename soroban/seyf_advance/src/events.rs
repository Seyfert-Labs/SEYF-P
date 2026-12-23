use soroban_sdk::{contractevent, Address};

use crate::storage::Params;

#[contractevent(topics = ["advance_opened"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AdvanceOpened {
    #[topic]
    pub user: Address,
    pub shares: i128,
    pub value: i128,
    pub advance: i128,
    pub expected_unlock_at: u64,
}

#[contractevent(topics = ["advance_repaid"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AdvanceRepaid {
    #[topic]
    pub user: Address,
    pub advance: i128,
}

#[contractevent(topics = ["advance_settled"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AdvanceSettled {
    #[topic]
    pub user: Address,
    pub shares_redeemed: i128,
    pub shares_returned: i128,
    /// USDC retirado del vault hacia la tesorería del contrato (>= adelanto).
    pub recovered: i128,
}

/// Cierre pagando el adelanto con acciones de la propia posición.
#[contractevent(topics = ["advance_closed"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AdvanceClosedWithShares {
    #[topic]
    pub user: Address,
    pub advance: i128,
    /// Acciones que pasan a la tesorería.
    pub shares_kept: i128,
    pub shares_returned: i128,
    /// `true` si cerró por vencimiento; `false` si lo firmó el usuario.
    pub expired: bool,
}

#[contractevent(topics = ["treasury_shares_redeemed"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TreasurySharesRedeemed {
    pub shares: i128,
    pub received: i128,
}

#[contractevent(topics = ["treasury_shares_withdrawn"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TreasurySharesWithdrawn {
    #[topic]
    pub to: Address,
    pub shares: i128,
}

#[contractevent(topics = ["params_updated"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ParamsUpdated {
    pub params: Params,
}

#[contractevent(topics = ["paused"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ContractPaused {
    pub admin: Address,
}

#[contractevent(topics = ["unpaused"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ContractUnpaused {
    pub admin: Address,
}

#[contractevent(topics = ["allowed_set"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AllowedSet {
    #[topic]
    pub user: Address,
    pub allowed: bool,
}

#[contractevent(topics = ["treasury_funded"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TreasuryFunded {
    #[topic]
    pub from: Address,
    pub amount: i128,
}

#[contractevent(topics = ["treasury_withdrawn"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TreasuryWithdrawn {
    #[topic]
    pub to: Address,
    pub amount: i128,
}

#[contractevent(topics = ["admin_proposed"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AdminProposed {
    pub current: Address,
    pub proposed: Address,
}

#[contractevent(topics = ["admin_changed"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AdminChanged {
    pub previous: Address,
    pub admin: Address,
}
