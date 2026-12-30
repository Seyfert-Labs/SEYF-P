use kanatoko::{
    mainnet,
    soroban_sdk::{self, contracttype, map, vec, Address, String, Val, Vec},
    InvokeErrorKind, ScenarioFork,
};

const FACTORY: &str = "CDKFHFJIET3A73A2YN4KV7NSV32S6YGQMUFH3DNJXLBWL4SKEGVRNFKI";
const STRATEGY: &str = "CDB2WMKQQNVZMEBY7Q7GZ5C7E7IAFSNMZ7GGVD6WKTCEWK7XOIAVZSAP";
const ROUTER: &str = "CAG5LRYQ5JVEUI5TEID72EYOVX44TTUJT5BQR2J6J77FH65PCCFAJDDH";
const USDC: &str = "CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75";

#[contracttype]
#[derive(Clone)]
struct Strategy {
    address: Address,
    name: String,
    paused: bool,
}

#[contracttype]
#[derive(Clone)]
struct Asset {
    address: Address,
    strategies: Vec<Strategy>,
}

#[contracttype]
#[derive(Clone)]
enum Instruction {
    Invest(Address, i128),
}

#[contracttype]
#[derive(Clone)]
struct Params {
    apy_bps: u32,
    max_advance_bps: u32,
    min_term_days: u32,
    max_term_days: u32,
    per_user_cap: i128,
    global_cap: i128,
    max_locked_value: i128,
    expiry_grace_days: u32,
    allowlist_on: bool,
}

// Misma configuración de activos y roles que scripts/multisig.sh.
fn create_vault(
    f: &ScenarioFork<'_>,
    usdc: &Address,
    strategy: &Address,
    manager: &Address,
    keeper: &Address,
) -> Address {
    let e = f.env();
    let roles = map![
        e,
        (0u32, f.local_account("emergency")),
        (1u32, f.local_account("fees")),
        (2u32, manager.clone()),
        (3u32, keeper.clone())
    ];
    let txt = |s: &str| String::from_str(e, s);
    let assets = vec![
        e,
        Asset {
            address: usdc.clone(),
            strategies: vec![
                e,
                Strategy {
                    address: strategy.clone(),
                    name: txt("USDC Blend Strategy"),
                    paused: false,
                },
            ],
        },
    ];
    let names = map![
        e,
        (txt("name"), txt("SEYF USDC")),
        (txt("symbol"), txt("SEYFUSDC"))
    ];
    f.invoke(
        &f.contract(FACTORY),
        "create_defindex_vault",
        (roles, 0u32, assets, f.contract(ROUTER), names, false),
    )
}

fn exercise(f: &ScenarioFork<'_>, wasm: &[u8]) {
    let e = f.env();
    f.mock_all_auths();
    let user = f.local_account("depositor");
    let usdc = f.contract(USDC);
    let strategy = f.contract(STRATEGY);
    let balance = |token: &Address, a: &Address| f.invoke::<i128>(token, "balance", (a.clone(),));
    f.fund_local_account(&user, 1_000_000_000);
    f.invoke::<()>(&usdc, "trust", (user.clone(),));
    f.invoke::<()>(&usdc, "mint", (user.clone(), 70_000_000i128));

    let manager = f.local_account("manager");
    let keeper = f.local_account("rebalance");
    let vault = create_vault(f, &usdc, &strategy, &manager, &keeper);
    let advance = f.deploy(
        wasm,
        (
            manager,
            vault.clone(),
            usdc.clone(),
            Params {
                apy_bps: 50,
                max_advance_bps: 500,
                min_term_days: 1,
                max_term_days: 30,
                per_user_cap: 10_000_000,
                global_cap: 20_000_000,
                max_locked_value: 1_000_000_000,
                expiry_grace_days: 0,
                allowlist_on: false,
            },
        ),
    );
    f.invoke::<()>(&advance, "fund_treasury", (user.clone(), 20_000_000i128));

    let amounts = vec![e, 50_000_000i128];
    f.invoke::<Val>(
        &vault,
        "deposit",
        (amounts.clone(), amounts, user.clone(), false),
    );
    assert_eq!(balance(&vault, &user), 49_999_000);
    // La pantalla cotiza el saldo completo por debajo del tope.
    let shares = 21_900_000i128;
    f.invoke::<()>(
        &vault,
        "transfer",
        (
            user.clone(),
            f.local_account("other"),
            49_999_000i128 - shares,
        ),
    );
    let quote = || f.invoke::<(i128, i128)>(&advance, "quote", (shares, 30u32));
    let old = quote();
    println!("Antes: {old:?}");
    f.invoke::<Val>(
        &vault,
        "rebalance",
        (
            keeper,
            vec![e, Instruction::Invest(strategy.clone(), 40_000_000)],
        ),
    );

    let idle = balance(&usdc, &vault);
    let invested = balance(&strategy, &vault);
    // Hasta dos unidades de redondeo entre la inversión y su valoración.
    assert!((39_999_998..=40_000_000).contains(&invested));
    assert!((49_999_998..=50_000_000).contains(&(idle + invested)));
    let new = quote();
    println!("Después: {new:?}, USDC {} + estrategia {}", idle, invested);
    assert_eq!(old, (shares, 9_000));
    // El redondeo depende de la posición de Blend en el ledger capturado.
    // Si no baja, ese ledger no sirve para reproducir este caso.
    assert!(new.1 < old.1, "la cotización no bajó en este ledger");
    assert_eq!(new.0, shares * (idle + invested) / 50_000_000);
    assert_eq!(new.1, new.0 * 50 * 30 / (10_000 * 365));
    let open = |min: i128| {
        // withSlippageUp en src/lib/advance/terms.ts (+0,5 %).
        let max = (min * 1005 + 999) / 1000;
        f.try_invoke::<i128>(
            &advance,
            "open_advance",
            (user.clone(), shares, 30u32, min, max, 0u32),
        )
    };
    let state = || {
        (
            balance(&usdc, &user),
            balance(&usdc, &advance),
            balance(&vault, &user),
            balance(&vault, &advance),
            f.invoke::<i128>(&advance, "outstanding", ()),
        )
    };
    let before = state();
    assert_eq!(before, (0, 20_000_000, shares, 0, 0));
    let err = open(old.1).unwrap_err();
    assert_eq!(err.kind, InvokeErrorKind::Contract(12)); // AdvanceBelowMin
    assert_eq!(state(), before);
    assert!(f
        .invoke::<Option<Val>>(&advance, "position", (user.clone(),))
        .is_none());
    let (_, updated) = quote();
    assert_eq!(updated, new.1);
    let paid = open(updated).unwrap();
    assert_eq!(paid, updated);
    assert_eq!(state(), (before.0 + paid, before.1 - paid, 0, shares, paid));
    f.invoke::<()>(&advance, "repay", (user.clone(),));
    assert_eq!(state(), before);
    println!("AdvanceBelowMin (12), nueva cotización pagada: {paid}");
}

fn main() {
    let mut args = std::env::args_os().skip(1);
    let wasm = std::fs::read(args.next().expect("ruta a seyf_advance.wasm")).unwrap();
    let path = std::path::PathBuf::from(args.next().expect("ruta a la captura local"));
    let run = mainnet().cache(&path);
    #[cfg(feature = "capture")]
    assert!(!path.exists(), "usa una ruta nueva para capturar");
    #[cfg(not(feature = "capture"))]
    let run = run.offline();
    let result = run.run(|f| exercise(f, &wasm)).unwrap();
    let source = result.fixture().provenance();
    println!(
        "Mainnet ledger {} (protocolo {})",
        source.ledger_sequence(),
        source.protocol_version()
    );
}
