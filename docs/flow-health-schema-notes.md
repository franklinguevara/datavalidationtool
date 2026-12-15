# Flow health: schema notes (FH0)

**Status:** draft for review, 14 Dec 2026. **Nothing in the stage checks may be written until the open questions
below are answered** (CLAUDE.md: never guess real-system column names).

This maps every stage of `examples/fuel-order-flow.yaml` (FH §2.1) to the tables and columns that would supply it
in **Ascend** (source), the **Vertrax parallel-production tenant** (target) and **SmartDrops production** (bridge).

## Sources used

| Source | What it gave |
|--------|--------------|
| Confluence FT 3379626005, *03 – Parallel Production Validation Strategy…* | Architecture only: a "VE order ID store" (orders table on the SmartDrops/integration side) and a "translation table" in SmartDrops production (§3.4–3.5). **No table or column names.** |
| Confluence FT 3813015637, *Ascend vs Vertrax Parallel Run: Comparison Fields* | Business fields to compare (customer, ship-to/tank, order and delivery date/time, product, gross/net gallons, fuel cost, unit price, tax lines, discounts, fees, invoice number/line count/total). **No table or column names.** |
| Confluence FT 3648716818, *Historical Delivery – Migration Entity* (rules HIST-001…012, tracker snapshot 14 Dec 2026) | **Real Ascend tables and columns** used by the data migration (listed below). Vertrax side is given as a screen (VE 40.15.00), not tables. |
| Confluence FT 3545268225, *VERTRAX Integration Specification* (title/summary only) | Vertrax is built on Acumatica. |
| This repo | No schemas, DDL or sample data for any of the three systems. |

I had no database access to any of the three systems.

Legend: **✅ documented** (named in a Confluence source above, not yet checked against the live DB) ·
**❓ open** (not found; question number in brackets) · **—** not applicable.

## What is documented for Ascend

From the Historical Delivery migration mapping:

| Table | Columns named | Notes |
|-------|---------------|-------|
| `OrderHdr` | `OrderNo`, `SysTrxNo`, `OrderSysNo` (HIST-001), `InvoiceNo` (HIST-010: "OrderHdr and ArInvoice joined using InvoiceNo=OrderNo") | Order header. |
| `OrderItem` | `Qty`, `UnitPrice`, `SysTrxNo` | Order lines. |
| `DDDeliveryHistory` | `OrderSysTrxNo`, `DelivGallons`, `ShiptoID`, "Delivery Date" | Delivery history. |
| `ARStandardAcct` / `ARStandardAccount` | `StandardAcctID`, `StandardAcctNo` | Customer account. Both spellings appear on the page (Q-A2). |
| `ARShipTo` | `StandardAcctID` | Ship-to (delivery location). |
| `DDTankShipToDetail` | `ScheduleType` | Tank on a ship-to. |
| `DDTankType` | `ActualTankSize` | Tank capacity. |
| `ARInvoice` / `ArInvoice` | `InvoiceNo` | Invoice header. |
| `ARInvoiceItem` | `UnitPrice`, `SysTrxNo` | Invoice lines. |

## Stage-by-stage map

### Key map (`order_key_map`, bridge = SmartDrops)

| Flow field | SmartDrops |
|------------|------------|
| `smartdrops_order_id` (flow key) | ❓ orders table name and its key column [Q-S1] |
| `ascend_order_no` | ❓ column holding the Ascend order number; is it `OrderHdr.OrderNo` or `SysTrxNo`? [Q-S2] |
| `ve_order_id` | ❓ "VE order ID store" column (null until create-order returns) [Q-S3] |
| `created_at` | ❓ when SmartDrops first saw the order; time zone [Q-S4] |
| `customer_number`, `region` | ❓ [Q-S5]. Regions in Confluence: Alaska, Puerto Rico, West Coast, Darwin |
| `worked_in_vertrax` (A3) | ❓ does a flag or list exist, and where? [Q-S6] |

### Translation table (`id_translation`, bridge)

| Need | SmartDrops |
|------|------------|
| Ascend ID → VE ID for customer, location, driver, truck, product | ❓ table name, columns (entity type / Ascend ID / VE ID?), one table or one per entity [Q-S7] |

### Stage `order_created` (check `orders`, compared)

| Field | Ascend | Vertrax |
|-------|--------|---------|
| Order ID (`ascend_order_no` / `ve_order_id`) | ✅ `OrderHdr.OrderNo` (or `SysTrxNo`, [Q-A1]) | ❓ [Q-V2] |
| `created_at` | ❓ order created date/time column on `OrderHdr` [Q-A3] | ❓ [Q-V2] |
| Customer number | ✅ `ARStandardAcct.StandardAcctNo` via `ARShipTo.StandardAcctID`; ❓ how `OrderHdr` links to the ship-to/account [Q-A4] | ❓ |
| Ship-to / tank | ✅ `DDDeliveryHistory.ShiptoID`; ❓ tank ID column, and the order-level column [Q-A4] | ❓ |
| Product code and grade | ❓ on `OrderItem`? [Q-A5] | ❓ |

### Stage `created_in_vertrax` (`from_key_map: target_id`)

No check: done when the key map returns a `ve_order_id`. Depends only on [Q-S3]. ❓ Whether SmartDrops also stores when
the VE ID was returned (better than "first seen by DVT") [Q-S8].

### Stage `dispatch_assigned` (check `dispatch_assignments`, repeatable)

| Field | Ascend | Vertrax |
|-------|--------|---------|
| Order ID, `assigned_at` | ❓ dispatch/assignment table; is re-dispatch history kept or overwritten? [Q-A6] | ❓ [Q-V3] |
| Driver, truck | ❓ [Q-A6] | ❓ [Q-V3] |

### Stage `delivered` (check `deliveries`, many, compared)

| Field | Ascend | Vertrax |
|-------|--------|---------|
| Order link | ✅ `DDDeliveryHistory.OrderSysTrxNo` → `OrderHdr` (join column unclear, [Q-A1]) | ❓ [Q-V4] |
| `delivery_ticket` (line key) | ❓ [Q-A7] | ❓ [Q-V4] |
| `delivered_at` | ✅ `DDDeliveryHistory` "Delivery Date": ❓ exact column name, does it include time, which time zone [Q-A8] | ❓ |
| `gross_gallons` | ❓ [Q-A9] | ❓ |
| `net_gallons` | ✅ `DDDeliveryHistory.DelivGallons` or `OrderItem.Qty` (HIST-009 changed 12/14), ❓ which one is net [Q-A9] | ❓ |
| Driver, truck, product | ❓ [Q-A6, Q-A5] | ❓ |
| Extended fuel cost | ✅ `OrderItem.Qty × OrderItem.UnitPrice` (HIST-010), ❓ for a live order or only after invoicing [Q-A10] | ❓ |

**Key question:** is `DDDeliveryHistory` written within minutes for live deliveries, or is it a history/archive
table? The hourly flow needs the live one [Q-A11].

### Stage `completed` (check `completions`)

| Field | Ascend | Vertrax |
|-------|--------|---------|
| `completed_at` | ❓ status column + timestamp, or a separate table [Q-A12] | ❓ [Q-V5] |

### Stage `invoiced` (check `invoices`, applies to worked orders, compared)

| Field | Ascend | Vertrax |
|-------|--------|---------|
| Order link | ✅ `ARInvoice.InvoiceNo = OrderHdr.OrderNo` (HIST-010) | ❓ [Q-V6] |
| `invoiced_at`, invoice number, total | ❓ columns on `ARInvoice` [Q-A13] | ❓ |
| Unit price, line count | ✅ `ARInvoiceItem.UnitPrice`, lines joined by `SysTrxNo` | ❓ |
| Taxes (type, jurisdiction, rate, amount), discounts, fees | ❓ [Q-A13] | ❓ |

### Stage `inventory_moved` (disabled, A2)

Not mapped; waits for the product team (A2).

### Ending `cancelled` (check `cancellations`)

| Field | Ascend | Vertrax |
|-------|--------|---------|
| `cancelled_at` | ❓ status value / table, timestamp [Q-A14] | ❓ [Q-V7] |

### Corrections (check `corrections`, reopens 7 days)

| Field | Ascend | Vertrax |
|-------|--------|---------|
| `corrected_at`, corrected net totals | ❓ how returns/corrections are stored (credit lines, edited rows, new ticket?) [Q-A15] | ❓ [Q-V8] |

## Open questions

### SmartDrops (bridge)
- **Q-S0** Can DVT get a read-only connection to the SmartDrops production DB (assumption A1)? Engine and version?
- **Q-S1** Name of the orders table that holds the VE order ID, and its primary key (the flow key).
- **Q-S2** Column with the Ascend order number, and whether it is `OrderHdr.OrderNo` or `OrderHdr.SysTrxNo`.
- **Q-S3** Column with the VE order ID (null until created in Vertrax?).
- **Q-S4** Column for when the order was created/first seen in SmartDrops, and its time zone.
- **Q-S5** Columns for customer number and region, or the join to get them.
- **Q-S6** How to tell which orders the test team works in Vertrax (A3): flag, list, customer set? If none exists, mark financial stages `applies_to: all`?
- **Q-S7** Translation table: name, columns, entity types covered (customer, location, driver, truck, product…).
- **Q-S8** Is the time the VE ID was returned stored anywhere?

### Ascend (source)
- **Q-A0** DB engine and version, and a read-only user for DVT.
- **Q-A1** Which column links `DDDeliveryHistory` to `OrderHdr`: HIST-001 says `OrderSysNo` ↔ `OrderSysTrxNo`, HIST-008 says `OrderSysTrxNo` ↔ `SysTrxNo`.
- **Q-A2** Exact table name: `ARStandardAcct` or `ARStandardAccount` (also `ARInvoice` vs `ArInvoice`).
- **Q-A3** Order created date/time column on `OrderHdr`, and its time zone.
- **Q-A4** How `OrderHdr` links to the ship-to, the customer account and the tank.
- **Q-A5** Product code and grade columns (on `OrderItem`?).
- **Q-A6** Dispatch assignment table, columns for driver and truck, and whether re-dispatches are kept.
- **Q-A7** Delivery ticket number column (line key for split deliveries).
- **Q-A8** Exact name of the "Delivery Date" column on `DDDeliveryHistory`, whether it carries time, time zone.
- **Q-A9** Gross and net gallons columns. Is `DelivGallons` gross or net? Why did HIST-009 move to `OrderItem.Qty`?
- **Q-A10** Is extended fuel cost available before invoicing?
- **Q-A11** Is `DDDeliveryHistory` written promptly for live deliveries, or is another table the live one?
- **Q-A12** How completion is recorded (status column + timestamp?).
- **Q-A13** Invoice date, number, total, and the tax, discount and fee line tables/columns.
- **Q-A14** How cancellation is recorded (status value, timestamp column).
- **Q-A15** How returns and corrections after completion are stored.

### Vertrax parallel tenant (target)
- **Q-V0** Read-only DB access (C6): direct DB or replica, engine and version. How is the parallel-production tenant separated from other tenants (own DB, or a tenant/company column that every query must filter on)?
- **Q-V1** Is there a Vertrax data dictionary or a contact on the Vertrax/Digital Grounds side who can name the tables behind the screens? I did not guess Acumatica table names.
- **Q-V2** Sales order table: VE order ID, created date/time, customer, location, product.
- **Q-V3** Dispatch assignment table (driver, vehicle, time, re-dispatch history).
- **Q-V4** Delivery table: order link, ticket number, delivered date/time, gross/net quantity, driver, vehicle, product.
- **Q-V5** Completion status/timestamp.
- **Q-V6** Invoice tables: order link, date, number, total, tax/discount/fee lines.
- **Q-V7** Cancellation status/timestamp.
- **Q-V8** Returns/corrections.

### Reference data sync monitor (spec §10, `examples/reference-data-sync/`)
- **Q-R1** Creation date/time column of customer accounts, ship-tos and equipment in Ascend, and its time zone.
- **Q-R2** Ship-to ID column on `ARShipTo`.
- **Q-R3** Equipment (tank, truck) table in Ascend: name, ID and creation columns.
- **Q-R4** Which Ascend ID the translation table stores per entity (e.g. `StandardAcctID` or `StandardAcctNo` for accounts). See also Q-S7.

### Applies to all three
- **Q-X1** Time zone of every timestamp column (UTC, local per region, or server time).
- **Q-X2** Is the fastest way to answer most of these a schema export (DDL or `INFORMATION_SCHEMA` dump) of the relevant tables from each system? If you share one, I'll fill this document from it and mark each mapping ✅ verified.
