/** SPEC_MONITORS_AND_RULES §6.1 example, verbatim: the demo's reference rule set (used by tests). */
export const SPEC_EXAMPLE_YAML = `version: 1
name: transaction-rules
description: Ascend vs Vertrax transaction-level rules
unmatched_tier: review            # A2 — tier when no rule applies (review or extreme only)

normalizers:                      # reusable transform chains
  us_phone: [digits_only, { strip_leading: "1" }]
  code: [trim, upper]

rules:
  - name: Missing transaction
    when: { defect_types: [MISSING_IN_TARGET] }
    tier: extreme

  - name: Product code spacing and case     # must come before the Extreme rule below
    when: { columns: [product_code] }
    equal_after: code
    tier: expected

  - name: Key fields must match
    when:
      columns: [customer_number, product_code, product_grade, gross_gallons, net_gallons, delivery_date, order_date]
    tier: extreme

  - name: Phone number format
    when: { columns: [phone, "*_phone"] }
    equal_after: us_phone
    tier: expected

  - name: Fuel price to 4 decimals
    when: { columns: [unit_price] }
    equal_after: [{ round: 4 }]
    tier: expected

  - name: Fuel cost large gap
    when: { columns: [extended_cost, invoice_total] }
    numeric: { abs_diff_gte: 100 }
    tier: extreme

  - name: Fuel cost within tolerance
    when: { columns: [extended_cost, invoice_total] }
    numeric: { within_abs: 0.05, or_within_pct: 0.1 }
    tier: expected

  - name: Tax line missing or extra
    when: { checks: [tax_lines], defect_types: [MISSING_IN_TARGET, MISSING_IN_SOURCE] }
    tier: extreme
`;
