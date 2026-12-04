use crate::config::KeyRing;
use crate::error::AppError;
use crate::services::audit::{AuditEventInput, AuditService};
use crate::services::catalog::encrypt_product_notes;
use rust_decimal::Decimal;
use serde_json::json;
use sqlx::{PgPool, Postgres, Transaction};
use std::collections::HashMap;
use std::str::FromStr;
use uuid::Uuid;

// arbitrary fixed lock id so concurrent startups serialize demo seeding
const SEED_ADVISORY_LOCK_KEY: i64 = 0x5045_4E45_4C4F_0305;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SeedOutcome {
    Disabled,
    SkippedExistingData {
        existing_categories: i64,
        existing_products: i64,
    },
    SkippedNoActor,
    Seeded {
        categories: usize,
        products: usize,
        movements: usize,
        encrypted_notes: usize,
    },
}

#[derive(sqlx::FromRow)]
struct SeedActorRow {
    id: Uuid,
    email: String,
}

struct DemoCategorySpec {
    code: &'static str,
    name: &'static str,
    description: &'static str,
}

struct DemoMovementSpec {
    movement_type: &'static str,
    delta: &'static str,
    inbound_unit_cost_eur: Option<&'static str>,
    reference_code: Option<&'static str>,
    reason: &'static str,
}

struct DemoProductSpec {
    sku: &'static str,
    barcode: Option<&'static str>,
    name: &'static str,
    description: &'static str,
    category_code: &'static str,
    base_unit: &'static str,
    allow_fractional: bool,
    bin_location: &'static str,
    reorder_point: &'static str,
    unit_price_eur: &'static str,
    notes: Option<&'static str>,
    archive_after_seed: bool,
    movements: &'static [DemoMovementSpec],
}

const DEMO_CATEGORIES: &[DemoCategorySpec] = &[
    DemoCategorySpec {
        code: "BEARINGS",
        name: "Bearings & Power Transmission",
        description: "Radial ball bearings, pillow blocks, and shaft couplings.",
    },
    DemoCategorySpec {
        code: "HYDRAULICS",
        name: "Hydraulic Valves & Hoses",
        description: "High-pressure manifolds, braided lines, and pressure gauges.",
    },
    DemoCategorySpec {
        code: "LUBRICANTS",
        name: "Industrial Lubricants & Fluids",
        description: "Synthetic gear oils, hydraulic fluids, and bearing greases.",
    },
    DemoCategorySpec {
        code: "FASTENERS",
        name: "Marine & Structural Fasteners",
        description: "A4 stainless hex bolts, locknuts, and anchor kits.",
    },
    DemoCategorySpec {
        code: "ELECTRICAL",
        name: "Control Relays & Wiring",
        description: "DIN-rail contactors and shielded sensor cabling.",
    },
    DemoCategorySpec {
        code: "PACKAGING",
        name: "Pallets & Shipping Crates",
        description: "Heat-treated Euro pallets and heavy corrugated liners.",
    },
];

const DEMO_PRODUCTS: &[DemoProductSpec] = &[
    // bearings (4 skus: 1 low-stock, 1 healthy, 1 depleted out-of-stock, 1 archived legacy)
    DemoProductSpec {
        sku: "HV-204-BRG",
        barcode: Some("890142500192"),
        name: "Sealed Roller Bearing 6204-2RS",
        description: "High-load radial bearing with double lip nitrile seals.",
        category_code: "BEARINGS",
        base_unit: "ea",
        allow_fractional: false,
        bin_location: "A-04-02",
        reorder_point: "20",
        unit_price_eur: "34.50",
        notes: Some("Supplier Nordic Motion AB: 6% rebate above 200 units/quarter."),
        archive_after_seed: false,
        movements: &[
            DemoMovementSpec {
                movement_type: "initial",
                delta: "24",
                inbound_unit_cost_eur: Some("18.200000"),
                reference_code: Some("PO-2026-011"),
                reason: "Opening Q4 bearing stock",
            },
            DemoMovementSpec {
                movement_type: "receive",
                delta: "16",
                inbound_unit_cost_eur: Some("19.450000"),
                reference_code: Some("PO-2026-042"),
                reason: "Restock shipment from Gothenburg hub",
            },
            DemoMovementSpec {
                movement_type: "dispatch",
                delta: "-26",
                inbound_unit_cost_eur: None,
                reference_code: Some("SO-2026-118"),
                reason: "Conveyor overhaul work order",
            },
        ],
    },
    DemoProductSpec {
        sku: "HV-308-PLW",
        barcode: Some("890142500215"),
        name: "Cast Iron Pillow Block UCP208",
        description: "40mm bore self-aligning housed bearing unit.",
        category_code: "BEARINGS",
        base_unit: "ea",
        allow_fractional: false,
        bin_location: "A-04-05",
        reorder_point: "12",
        unit_price_eur: "62.00",
        notes: None,
        archive_after_seed: false,
        movements: &[
            DemoMovementSpec {
                movement_type: "initial",
                delta: "30",
                inbound_unit_cost_eur: Some("31.500000"),
                reference_code: Some("PO-2026-014"),
                reason: "Opening warehouse balance",
            },
            DemoMovementSpec {
                movement_type: "dispatch",
                delta: "-8",
                inbound_unit_cost_eur: None,
                reference_code: Some("SO-2026-129"),
                reason: "Line 3 maintenance dispatch",
            },
            DemoMovementSpec {
                movement_type: "cycle_count",
                delta: "2",
                inbound_unit_cost_eur: None,
                reference_code: Some("CC-2026-03"),
                reason: "Found two units in overflow bin A-04-06",
            },
        ],
    },
    DemoProductSpec {
        sku: "HV-512-CPL",
        barcode: Some("890142500284"),
        name: "Elastomer Jaw Coupling 28mm",
        description: "Torsionally flexible hub with polyurethane spider.",
        category_code: "BEARINGS",
        base_unit: "ea",
        allow_fractional: false,
        bin_location: "A-06-11",
        reorder_point: "10",
        unit_price_eur: "44.00",
        notes: Some("Sole source lead time is 18 business days; expedite via air if urgent."),
        archive_after_seed: false,
        movements: &[
            DemoMovementSpec {
                movement_type: "initial",
                delta: "6",
                inbound_unit_cost_eur: Some("22.800000"),
                reference_code: Some("PO-2026-019"),
                reason: "Opening stock lot",
            },
            DemoMovementSpec {
                movement_type: "dispatch",
                delta: "-6",
                inbound_unit_cost_eur: None,
                reference_code: Some("SO-2026-144"),
                reason: "Emergency pump coupling replacement",
            },
        ],
    },
    DemoProductSpec {
        sku: "HV-101-OLD",
        barcode: None,
        name: "Legacy Open Bearing 6001 (Discontinued)",
        description: "Replaced by sealed 6204-2RS series.",
        category_code: "BEARINGS",
        base_unit: "ea",
        allow_fractional: false,
        bin_location: "Z-99-01",
        reorder_point: "0",
        unit_price_eur: "11.00",
        notes: None,
        archive_after_seed: true,
        movements: &[
            DemoMovementSpec {
                movement_type: "initial",
                delta: "5",
                inbound_unit_cost_eur: Some("4.500000"),
                reference_code: Some("PO-2025-901"),
                reason: "Legacy stock transfer",
            },
            DemoMovementSpec {
                movement_type: "dispatch",
                delta: "-5",
                inbound_unit_cost_eur: None,
                reference_code: Some("SO-2026-002"),
                reason: "Final clearance before archival",
            },
        ],
    },
    // hydraulics (3 skus: 1 low-stock, 2 healthy)
    DemoProductSpec {
        sku: "HYD-250-GAG",
        barcode: Some("890142500314"),
        name: "Glycerin Pressure Gauge 0-250 Bar",
        description: "63mm stainless steel dial, 1/4 BSP bottom entry.",
        category_code: "HYDRAULICS",
        base_unit: "ea",
        allow_fractional: false,
        bin_location: "B-01-03",
        reorder_point: "15",
        unit_price_eur: "49.50",
        notes: Some("Batch certificate stored in QA binder #14; recalibrate every 24 months."),
        archive_after_seed: false,
        movements: &[
            DemoMovementSpec {
                movement_type: "initial",
                delta: "18",
                inbound_unit_cost_eur: Some("24.000000"),
                reference_code: Some("PO-2026-022"),
                reason: "Initial calibration lot",
            },
            DemoMovementSpec {
                movement_type: "dispatch",
                delta: "-9",
                inbound_unit_cost_eur: None,
                reference_code: Some("SO-2026-132"),
                reason: "Press bay retrofit",
            },
            DemoMovementSpec {
                movement_type: "damage",
                delta: "-1",
                inbound_unit_cost_eur: None,
                reference_code: Some("DMG-2026-04"),
                reason: "Cracked lens during bin transfer",
            },
        ],
    },
    DemoProductSpec {
        sku: "HYD-400-VLV",
        barcode: Some("890142500352"),
        name: "Directional Control Valve 4/3 Way",
        description: "24V DC solenoid-operated CETOP 3 hydraulic spool valve.",
        category_code: "HYDRAULICS",
        base_unit: "ea",
        allow_fractional: false,
        bin_location: "B-02-01",
        reorder_point: "6",
        unit_price_eur: "215.00",
        notes: Some("Direct OEM pricing under contract #HY-882 (do not share externally)."),
        archive_after_seed: false,
        movements: &[
            DemoMovementSpec {
                movement_type: "initial",
                delta: "10",
                inbound_unit_cost_eur: Some("128.500000"),
                reference_code: Some("PO-2026-025"),
                reason: "Opening hydraulic inventory",
            },
            DemoMovementSpec {
                movement_type: "receive",
                delta: "6",
                inbound_unit_cost_eur: Some("134.000000"),
                reference_code: Some("PO-2026-061"),
                reason: "Q4 safety buffer delivery",
            },
            DemoMovementSpec {
                movement_type: "dispatch",
                delta: "-4",
                inbound_unit_cost_eur: None,
                reference_code: Some("SO-2026-151"),
                reason: "Dock leveler repair order",
            },
        ],
    },
    DemoProductSpec {
        sku: "HYD-R2T-HSE",
        barcode: Some("890142500390"),
        name: "Double-Braid Hydraulic Hose DN16",
        description: "EN 853 2SN abrasion-resistant bulk hydraulic hose.",
        category_code: "HYDRAULICS",
        base_unit: "m",
        allow_fractional: true,
        bin_location: "B-03-04",
        reorder_point: "40",
        unit_price_eur: "14.80",
        notes: None,
        archive_after_seed: false,
        movements: &[
            DemoMovementSpec {
                movement_type: "initial",
                delta: "120.5",
                inbound_unit_cost_eur: Some("7.900000"),
                reference_code: Some("PO-2026-029"),
                reason: "Two full reels received",
            },
            DemoMovementSpec {
                movement_type: "dispatch",
                delta: "-34.25",
                inbound_unit_cost_eur: None,
                reference_code: Some("SO-2026-140"),
                reason: "Custom hose assembly cuts",
            },
        ],
    },
    // lubricants (3 skus: fractional l and kg, 1 low-stock)
    DemoProductSpec {
        sku: "LUB-220-OIL",
        barcode: Some("890142500413"),
        name: "Synthetic Gear Oil ISO VG 220",
        description: "PAO synthetic extreme-pressure industrial gear lubricant.",
        category_code: "LUBRICANTS",
        base_unit: "l",
        allow_fractional: true,
        bin_location: "C-01-01",
        reorder_point: "60",
        unit_price_eur: "11.90",
        notes: None,
        archive_after_seed: false,
        movements: &[
            DemoMovementSpec {
                movement_type: "initial",
                delta: "208.0",
                inbound_unit_cost_eur: Some("6.150000"),
                reference_code: Some("PO-2026-031"),
                reason: "Standard 208L drum opening stock",
            },
            DemoMovementSpec {
                movement_type: "dispatch",
                delta: "-42.5",
                inbound_unit_cost_eur: None,
                reference_code: Some("SO-2026-122"),
                reason: "Gearbox scheduled oil change",
            },
            DemoMovementSpec {
                movement_type: "damage",
                delta: "-3.5",
                inbound_unit_cost_eur: None,
                reference_code: Some("DMG-2026-07"),
                reason: "Transfer pump spill write-off",
            },
        ],
    },
    DemoProductSpec {
        sku: "LUB-EP2-GRS",
        barcode: Some("890142500451"),
        name: "Lithium Complex Bearing Grease EP2",
        description: "High-temperature water-resistant bearing grease.",
        category_code: "LUBRICANTS",
        base_unit: "kg",
        allow_fractional: true,
        bin_location: "C-01-04",
        reorder_point: "25",
        unit_price_eur: "14.25",
        notes: Some("HAZMAT SDS rev 2026-02 on file; store below 35C."),
        archive_after_seed: false,
        movements: &[
            DemoMovementSpec {
                movement_type: "initial",
                delta: "36.0",
                inbound_unit_cost_eur: Some("7.400000"),
                reference_code: Some("PO-2026-033"),
                reason: "Opening bulk pails",
            },
            DemoMovementSpec {
                movement_type: "dispatch",
                delta: "-18.75",
                inbound_unit_cost_eur: None,
                reference_code: Some("SO-2026-148"),
                reason: "Plant-wide lubrication round",
            },
        ],
    },
    DemoProductSpec {
        sku: "LUB-46H-FLD",
        barcode: Some("890142500482"),
        name: "Anti-Wear Hydraulic Fluid ISO 46",
        description: "Zinc-stabilized hydraulic oil for high-pressure pumps.",
        category_code: "LUBRICANTS",
        base_unit: "l",
        allow_fractional: true,
        bin_location: "C-02-01",
        reorder_point: "100",
        unit_price_eur: "6.40",
        notes: None,
        archive_after_seed: false,
        movements: &[
            DemoMovementSpec {
                movement_type: "initial",
                delta: "160.0",
                inbound_unit_cost_eur: Some("3.200000"),
                reference_code: Some("PO-2026-035"),
                reason: "Initial tank fill",
            },
            DemoMovementSpec {
                movement_type: "receive",
                delta: "100.0",
                inbound_unit_cost_eur: Some("3.500000"),
                reference_code: Some("PO-2026-070"),
                reason: "Mid-quarter bulk top-up",
            },
            DemoMovementSpec {
                movement_type: "cycle_count",
                delta: "-4.5",
                inbound_unit_cost_eur: None,
                reference_code: Some("CC-2026-05"),
                reason: "Dipstick variance reconciliation",
            },
        ],
    },
    // fasteners (3 skus: box & ea, 1 low-stock)
    DemoProductSpec {
        sku: "FAS-M8-HEX",
        barcode: Some("890142500512"),
        name: "M8x30 A4 Stainless Hex Bolts (100/box)",
        description: "DIN 933 marine-grade 316 stainless steel machine bolts.",
        category_code: "FASTENERS",
        base_unit: "box",
        allow_fractional: false,
        bin_location: "D-01-01",
        reorder_point: "15",
        unit_price_eur: "18.50",
        notes: None,
        archive_after_seed: false,
        movements: &[
            DemoMovementSpec {
                movement_type: "initial",
                delta: "45",
                inbound_unit_cost_eur: Some("9.800000"),
                reference_code: Some("PO-2026-040"),
                reason: "Opening fastener stock",
            },
            DemoMovementSpec {
                movement_type: "dispatch",
                delta: "-12",
                inbound_unit_cost_eur: None,
                reference_code: Some("SO-2026-135"),
                reason: "Assembly bench replenishment",
            },
        ],
    },
    DemoProductSpec {
        sku: "FAS-M12-ANC",
        barcode: Some("890142500543"),
        name: "M12 Wedge Anchor Studs (50/box)",
        description: "Zinc-plated structural concrete expansion anchors.",
        category_code: "FASTENERS",
        base_unit: "box",
        allow_fractional: false,
        bin_location: "D-01-04",
        reorder_point: "10",
        unit_price_eur: "32.00",
        notes: None,
        archive_after_seed: false,
        movements: &[
            DemoMovementSpec {
                movement_type: "initial",
                delta: "14",
                inbound_unit_cost_eur: Some("16.500000"),
                reference_code: Some("PO-2026-041"),
                reason: "Racking installation reserve",
            },
            DemoMovementSpec {
                movement_type: "dispatch",
                delta: "-8",
                inbound_unit_cost_eur: None,
                reference_code: Some("SO-2026-153"),
                reason: "Aisle F pallet rack anchoring",
            },
        ],
    },
    DemoProductSpec {
        sku: "FAS-M10-NYL",
        barcode: Some("890142500598"),
        name: "M10 Nylon Insert Locknuts (200/box)",
        description: "DIN 985 A2 stainless vibration-resistant locknuts.",
        category_code: "FASTENERS",
        base_unit: "box",
        allow_fractional: false,
        bin_location: "D-02-02",
        reorder_point: "12",
        unit_price_eur: "14.90",
        notes: None,
        archive_after_seed: false,
        movements: &[DemoMovementSpec {
            movement_type: "initial",
            delta: "28",
            inbound_unit_cost_eur: Some("7.250000"),
            reference_code: Some("PO-2026-044"),
            reason: "Opening locknut supply",
        }],
    },
    // electrical (2 skus: ea & m, 1 low-stock)
    DemoProductSpec {
        sku: "ELC-24V-RLY",
        barcode: Some("890142500611"),
        name: "24V DC Slim Interface Relay 6A",
        description: "6.2mm DIN-rail socket relay with LED status indicator.",
        category_code: "ELECTRICAL",
        base_unit: "ea",
        allow_fractional: false,
        bin_location: "E-01-02",
        reorder_point: "25",
        unit_price_eur: "16.40",
        notes: Some("Approved alternate: Finder 38.51.7.024 if Phoenix stock slips."),
        archive_after_seed: false,
        movements: &[
            DemoMovementSpec {
                movement_type: "initial",
                delta: "32",
                inbound_unit_cost_eur: Some("8.900000"),
                reference_code: Some("PO-2026-050"),
                reason: "Control panel spares",
            },
            DemoMovementSpec {
                movement_type: "dispatch",
                delta: "-14",
                inbound_unit_cost_eur: None,
                reference_code: Some("SO-2026-160"),
                reason: "Sorter PLC cabinet upgrade",
            },
        ],
    },
    DemoProductSpec {
        sku: "ELC-4X1-CBL",
        barcode: Some("890142500642"),
        name: "Shielded Control Cable 4x1.5mm2",
        description: "Oil-resistant PUR jacketed flexible industrial cable.",
        category_code: "ELECTRICAL",
        base_unit: "m",
        allow_fractional: true,
        bin_location: "E-02-01",
        reorder_point: "75",
        unit_price_eur: "4.60",
        notes: None,
        archive_after_seed: false,
        movements: &[
            DemoMovementSpec {
                movement_type: "initial",
                delta: "250.0",
                inbound_unit_cost_eur: Some("2.150000"),
                reference_code: Some("PO-2026-052"),
                reason: "Opening drum inventory",
            },
            DemoMovementSpec {
                movement_type: "dispatch",
                delta: "-65.5",
                inbound_unit_cost_eur: None,
                reference_code: Some("SO-2026-164"),
                reason: "Dock sensor rewiring",
            },
        ],
    },
    // packaging (2 skus: pallet & ea)
    DemoProductSpec {
        sku: "PKG-EUR-PLT",
        barcode: Some("890142500710"),
        name: "EPAL Euro Pallet 1200x800mm",
        description: "ISPM-15 heat-treated Grade A timber shipping pallet.",
        category_code: "PACKAGING",
        base_unit: "pallet",
        allow_fractional: false,
        bin_location: "F-08-01",
        reorder_point: "20",
        unit_price_eur: "24.00",
        notes: None,
        archive_after_seed: false,
        movements: &[
            DemoMovementSpec {
                movement_type: "initial",
                delta: "64",
                inbound_unit_cost_eur: Some("13.500000"),
                reference_code: Some("PO-2026-055"),
                reason: "Staging yard pallet pool",
            },
            DemoMovementSpec {
                movement_type: "receive",
                delta: "20",
                inbound_unit_cost_eur: Some("14.200000"),
                reference_code: Some("PO-2026-080"),
                reason: "Carrier return credit batch",
            },
            DemoMovementSpec {
                movement_type: "dispatch",
                delta: "-32",
                inbound_unit_cost_eur: None,
                reference_code: Some("SO-2026-170"),
                reason: "Weekly outbound freight",
            },
        ],
    },
    DemoProductSpec {
        sku: "PKG-CRT-604",
        barcode: Some("890142500741"),
        name: "Heavy-Duty Shipping Crate 600x400",
        description: "Double-wall stackable export crate with reinforced corners.",
        category_code: "PACKAGING",
        base_unit: "ea",
        allow_fractional: false,
        bin_location: "F-08-03",
        reorder_point: "30",
        unit_price_eur: "12.50",
        notes: None,
        archive_after_seed: false,
        movements: &[
            DemoMovementSpec {
                movement_type: "initial",
                delta: "80",
                inbound_unit_cost_eur: Some("5.600000"),
                reference_code: Some("PO-2026-058"),
                reason: "Opening packaging stock",
            },
            DemoMovementSpec {
                movement_type: "dispatch",
                delta: "-22",
                inbound_unit_cost_eur: None,
                reference_code: Some("SO-2026-175"),
                reason: "Export dispatch packing",
            },
        ],
    },
];

fn parse_static_decimal(raw: &str) -> Result<Decimal, AppError> {
    Decimal::from_str(raw)
        .map_err(|e| AppError::internal(format!("invalid static seed decimal '{raw}': {e}")))
}

fn namespaced(prefix: &str, value: &str) -> String {
    if prefix.is_empty() {
        value.to_string()
    } else {
        format!("{prefix}-{value}")
    }
}

#[cfg(feature = "test-helpers")]
pub async fn seed_demo_warehouse_in_tx(
    tx: &mut Transaction<'_, Postgres>,
    keyring: &KeyRing,
    actor_user_id: Uuid,
    actor_email: &str,
    namespace: &str,
) -> Result<SeedOutcome, AppError> {
    seed_demo_warehouse_in_tx_inner(tx, keyring, actor_user_id, actor_email, namespace).await
}

async fn seed_demo_warehouse_in_tx_inner(
    tx: &mut Transaction<'_, Postgres>,
    keyring: &KeyRing,
    actor_user_id: Uuid,
    actor_email: &str,
    namespace: &str,
) -> Result<SeedOutcome, AppError> {
    let ns = namespace.trim().to_ascii_uppercase();
    let mut cat_ids: HashMap<&'static str, Uuid> = HashMap::with_capacity(DEMO_CATEGORIES.len());

    for cat in DEMO_CATEGORIES {
        let id = Uuid::new_v4();
        let code = namespaced(&ns, cat.code);
        let name = if ns.is_empty() {
            cat.name.to_string()
        } else {
            format!("[{ns}] {}", cat.name)
        };

        sqlx::query(
            r#"
            INSERT INTO public.categories (id, name, code, description)
            VALUES ($1, $2, $3, $4)
            "#,
        )
        .bind(id)
        .bind(&name)
        .bind(&code)
        .bind(cat.description)
        .execute(&mut **tx)
        .await?;

        cat_ids.insert(cat.code, id);
    }

    let mut movement_count: usize = 0;
    let mut encrypted_notes_count: usize = 0;

    for prod in DEMO_PRODUCTS {
        let Some(&category_id) = cat_ids.get(prod.category_code) else {
            return Err(AppError::internal(format!(
                "demo product '{}' references unknown category '{}'",
                prod.sku, prod.category_code
            )));
        };

        let product_id = Uuid::new_v4();
        let sku = namespaced(&ns, prod.sku);
        let barcode = prod.barcode.map(|b| namespaced(&ns, b));
        let reorder_point = parse_static_decimal(prod.reorder_point)?;
        let unit_price_eur = parse_static_decimal(prod.unit_price_eur)?;
        let encrypted_notes = encrypt_product_notes(keyring, product_id, prod.notes)?;
        if encrypted_notes.is_some() {
            encrypted_notes_count += 1;
        }

        sqlx::query(
            r#"
            INSERT INTO public.products (
                id, sku, barcode, name, description, category_id,
                base_unit, allow_fractional, bin_location, reorder_point,
                currency_code, unit_price_eur, encrypted_notes, is_archived
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'EUR', $11, $12, FALSE)
            "#,
        )
        .bind(product_id)
        .bind(&sku)
        .bind(&barcode)
        .bind(prod.name)
        .bind(prod.description)
        .bind(category_id)
        .bind(prod.base_unit)
        .bind(prod.allow_fractional)
        .bind(prod.bin_location)
        .bind(reorder_point)
        .bind(unit_price_eur)
        .bind(&encrypted_notes)
        .execute(&mut **tx)
        .await?;

        for mv in prod.movements {
            let delta = parse_static_decimal(mv.delta)?;
            let inbound_cost = mv
                .inbound_unit_cost_eur
                .map(parse_static_decimal)
                .transpose()?;

            sqlx::query(
                "SELECT id FROM public.record_stock_movement($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)",
            )
            .bind(Uuid::new_v4())
            .bind(product_id)
            .bind(mv.movement_type)
            .bind(delta)
            .bind(inbound_cost)
            .bind(mv.reference_code)
            .bind(mv.reason)
            .bind(Some(actor_user_id))
            .bind(Option::<Uuid>::None)
            .bind(actor_email)
            .bind("")
            .fetch_one(&mut **tx)
            .await?;

            movement_count += 1;
        }

        if prod.archive_after_seed {
            sqlx::query(
                "UPDATE public.products SET is_archived = TRUE, updated_at = pg_catalog.now() WHERE id = $1",
            )
            .bind(product_id)
            .execute(&mut **tx)
            .await?;
        }
    }

    AuditService::record_event(
        tx,
        &AuditEventInput {
            actor_user_id: None,
            actor_api_key_id: None,
            actor_label: "system:seed".to_string(),
            action: "system.seed.executed".to_string(),
            entity_type: "system".to_string(),
            entity_id: None,
            ip_address: String::new(),
            details: json!({
                "categories": DEMO_CATEGORIES.len(),
                "products": DEMO_PRODUCTS.len(),
                "movements": movement_count,
                "encrypted_notes": encrypted_notes_count
            }),
        },
    )
    .await?;

    Ok(SeedOutcome::Seeded {
        categories: DEMO_CATEGORIES.len(),
        products: DEMO_PRODUCTS.len(),
        movements: movement_count,
        encrypted_notes: encrypted_notes_count,
    })
}

pub async fn seed_demo_warehouse(
    pool: &PgPool,
    keyring: &KeyRing,
    enabled: bool,
) -> Result<SeedOutcome, AppError> {
    if !enabled {
        return Ok(SeedOutcome::Disabled);
    }

    let mut tx = pool.begin().await?;

    sqlx::query("SELECT pg_catalog.pg_advisory_xact_lock($1)")
        .bind(SEED_ADVISORY_LOCK_KEY)
        .execute(&mut *tx)
        .await?;

    let existing_categories: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM public.categories")
        .fetch_one(&mut *tx)
        .await?;
    let existing_products: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM public.products")
        .fetch_one(&mut *tx)
        .await?;

    if existing_categories > 0 || existing_products > 0 {
        tx.commit().await?;
        return Ok(SeedOutcome::SkippedExistingData {
            existing_categories,
            existing_products,
        });
    }

    let actor = sqlx::query_as::<_, SeedActorRow>(
        r#"
        SELECT id, email
        FROM public.users
        WHERE is_active = TRUE
          AND role IN ('admin', 'manager')
        ORDER BY CASE WHEN role = 'admin' THEN 0 ELSE 1 END, created_at ASC, id ASC
        LIMIT 1
        "#,
    )
    .fetch_optional(&mut *tx)
    .await?;

    let Some(actor) = actor else {
        tx.commit().await?;
        return Ok(SeedOutcome::SkippedNoActor);
    };

    let outcome =
        seed_demo_warehouse_in_tx_inner(&mut tx, keyring, actor.id, &actor.email, "").await?;
    tx.commit().await?;

    Ok(outcome)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{
        validate_movement_delta, validate_quantity, validate_unit_cost_eur,
        validate_unit_price_eur, BaseUnit, MovementType,
    };
    use crate::services::catalog::{
        validate_barcode, validate_bin_location, validate_category_code, validate_category_name,
        validate_notes, validate_product_name, validate_sku, validate_unit_fractional_pair,
    };
    use crate::services::ledger::{validate_movement_reason, validate_reference_code};
    use std::collections::HashSet;

    #[test]
    fn demo_dataset_invariants_hold() {
        assert!(DEMO_CATEGORIES.len() >= 5);
        assert!(DEMO_PRODUCTS.len() >= 15);

        let mut cat_codes = HashSet::new();
        for cat in DEMO_CATEGORIES {
            let code = validate_category_code(cat.code).expect("valid category code");
            validate_category_name(cat.name).expect("valid category name");
            assert!(cat_codes.insert(code), "duplicate demo category code");
        }

        let mut skus = HashSet::new();
        let mut barcodes = HashSet::new();
        let mut low_stock_active = 0usize;
        let mut archived_count = 0usize;
        let mut notes_count = 0usize;
        let mut total_movements = 0usize;

        for prod in DEMO_PRODUCTS {
            let sku = validate_sku(prod.sku).expect("valid demo sku");
            assert!(skus.insert(sku), "duplicate demo sku");

            if let Some(bc) = validate_barcode(prod.barcode).expect("valid demo barcode") {
                assert!(barcodes.insert(bc), "duplicate demo barcode");
            }

            validate_product_name(prod.name).expect("valid demo product name");
            assert!(
                cat_codes.contains(prod.category_code),
                "unknown demo category code"
            );

            let bu = BaseUnit::from_str(prod.base_unit).expect("valid base unit");
            validate_unit_fractional_pair(bu, prod.allow_fractional).expect("valid unit/frac");
            validate_bin_location(prod.bin_location).expect("valid bin");

            let rp = validate_quantity(
                Decimal::from_str(prod.reorder_point).unwrap(),
                prod.allow_fractional,
            )
            .expect("valid reorder point");
            validate_unit_price_eur(Decimal::from_str(prod.unit_price_eur).unwrap())
                .expect("valid price");

            if validate_notes(prod.notes).expect("valid notes").is_some() {
                notes_count += 1;
            }

            let mut qty = Decimal::ZERO;
            for mv in prod.movements {
                let mt = MovementType::from_str(mv.movement_type).expect("valid movement type");
                let delta = validate_movement_delta(
                    Decimal::from_str(mv.delta).unwrap(),
                    prod.allow_fractional,
                )
                .expect("valid delta");
                if let Some(c) = mv.inbound_unit_cost_eur {
                    validate_unit_cost_eur(Decimal::from_str(c).unwrap()).expect("valid cost");
                }
                match mt {
                    MovementType::Initial | MovementType::Receive => {
                        assert!(delta > Decimal::ZERO);
                        assert!(mv.inbound_unit_cost_eur.is_some());
                    }
                    MovementType::Dispatch | MovementType::Damage => {
                        assert!(delta < Decimal::ZERO);
                        assert!(mv.inbound_unit_cost_eur.is_none());
                    }
                    MovementType::CycleCount => {
                        assert!(!delta.is_zero());
                    }
                }
                validate_reference_code(mv.reference_code).expect("valid reference");
                validate_movement_reason(mv.reason).expect("valid reason");
                qty += delta;
                assert!(qty >= Decimal::ZERO, "negative demo stock for {}", prod.sku);
                total_movements += 1;
            }

            if prod.archive_after_seed {
                archived_count += 1;
            } else if qty <= rp {
                low_stock_active += 1;
            }
        }

        assert!(low_stock_active >= 5, "expected at least 5 low-stock skus");
        assert!(archived_count >= 1, "expected at least 1 archived sku");
        assert!(notes_count >= 5, "expected at least 5 encrypted note skus");
        assert!(total_movements >= 25, "expected multi-lot movement history");
    }
}
