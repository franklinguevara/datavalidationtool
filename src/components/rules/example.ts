/**
 * Starter rule set for "Start from example" (SPEC_MONITORS_AND_RULES §6.1). A copy of the canonical
 * examples/transaction-rules.yaml, embedded so the editor needs no extra request.
 */
export const EXAMPLE_RULE_SET = `# Deviation rules for the fixture checks (fixtures/checks/source_checks.sql), in the style of
# SPEC_MONITORS_AND_RULES §6.1. A run against any fixture target gives the tiers in
# fixtures/expected-tiers.json: 5 Expected, 9 Review, 5 Extreme → run status "Failed".
#
# Rules are first-match, top to bottom. An Expected rule for a column must come BEFORE a broader
# Extreme rule on the same column ("Empty description equals NULL" before "Product fields must match"),
# and a "large gap" Extreme rule before the matching tolerance rule.
version: 1
name: transaction-rules
description: Fixture source (PostgreSQL) vs migrated target — demo rule set
unmatched_tier: review            # A2: a difference no rule explains is Review

normalizers:                      # reusable transform chains
  blank_is_null: [trim, null_equals_empty]
  code: [trim, upper]

rules:
  - name: Row counts must match
    when: { checks: ["*_row_count"] }
    tier: extreme
    note: A lost or extra customer blocks cutover

  - name: Missing customer
    when: { checks: [customers_full_compare], defect_types: [MISSING_IN_TARGET] }
    tier: extreme

  - name: Contact details may change
    when: { columns: [email, phone, "*_phone"] }
    tier: review
    note: Customers updated contact details during the migration window; confirm with Customer Service

  - name: Balance large gap
    when: { columns: [balance] }
    numeric: { abs_diff_gte: 100 }
    tier: extreme

  - name: Balance within tolerance
    when: { columns: [balance] }
    numeric: { within_abs: 0.05, or_within_pct: 5 }
    tier: expected
    note: Late fees posted after the extract; agreed with Finance

  - name: Renamed phone column
    when: { checks: [customer_contacts], defect_types: [SCHEMA_MISMATCH] }
    tier: expected
    note: phone was renamed to phone_number in the target schema

  - name: Order counts must match
    when: { columns: [orders] }
    tier: extreme

  - name: Revenue large gap
    when: { columns: [revenue] }
    numeric: { abs_diff_gte: 100 }
    tier: extreme

  - name: Revenue within 2 percent
    when: { columns: [revenue] }
    numeric: { within_pct: 2 }
    tier: expected

  - name: Status distribution shift
    when: { checks: [order_status_distribution] }
    tier: review
    note: Order statuses were re-mapped; Operations to confirm the new mapping

  - name: Duplicate product
    when: { defect_types: [DUPLICATE_KEY] }
    tier: extreme

  - name: Empty description equals NULL       # must come before the Extreme rule below
    when: { columns: [description] }
    equal_after: blank_is_null
    tier: expected

  - name: Product code spacing and case
    when: { columns: [sku] }
    equal_after: code
    tier: expected

  - name: Product fields must match
    when: { checks: [products_by_sku], columns: [name, price, description, created_at] }
    tier: extreme
`;

/** "Write your own": the smallest valid rule set, one rule to edit. */
export const STARTER_RULE_SET = `version: 1
name: my-rules
unmatched_tier: review

rules:
  - name: Ignore spaces around text
    when: { defect_types: [VALUE_MISMATCH] }
    equal_after: [trim]
    tier: expected
`;
