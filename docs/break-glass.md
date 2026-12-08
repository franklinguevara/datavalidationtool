# Break-glass (emergency) account

SPEC_PHASE2 §1.5, §3.2. DVT has one local account that does not depend on Microsoft Entra ID. It is a System Admin
and exists for emergencies only: Entra outage, a misconfigured app registration, an expired client secret, or the
Entra System Admin leaving the company.

## When to use it

- Nobody can sign in with Microsoft and something must be done in DVT.
- The Entra System Admin slot must be **transferred** (only this account can do it: Admin → System admins).

Do **not** use it for day-to-day administration. Every sign-in is recorded with severity HIGH and shown as a banner to
the Entra System Admin at their next visit.

## Setup (first boot)

1. Store the values in Secrets Manager:
   - `DVT_BREAKGLASS_USERNAME` (plain env var), e.g. `breakglass`.
   - `dvt/breakglass-initial-password` → `DVT_BREAKGLASS_INITIAL_PASSWORD`, at least 16 characters
     (`openssl rand -base64 24`).
2. On first boot DVT creates the account (only if none exists; there is never a second one).
3. Two people (for example the CIO and the security officer) sign in together at
   `https://<DVT_HOSTNAME>/login/admin` and:
   1. change the password (at least 16 characters), and
   2. enroll an authenticator app (TOTP): add the setup key shown on screen, then enter the code.
4. Store the new password and the authenticator in the company vault (for example a sealed entry in the password
   manager with a separate custodian for the authenticator device or seed). The initial password in Secrets Manager
   is no longer used; you may delete it.

Until both steps are done, the account can do nothing else.

## Signing in

`/login` → **Emergency admin sign-in** → username + password → 6-digit code.

- Sessions last at most **1 hour**, regardless of activity.
- 5 failed attempts in 15 minutes (per username or IP) lock sign-in for 15 minutes; every failure is audited.
- `DVT_BREAKGLASS_ENABLED=false` hides the page and refuses all break-glass endpoints. The account stays in the
  database, so it can be used again by setting the variable back to `true` and restarting the service.

## Rotating the password

Rotate after every use and at least yearly:

1. Sign in, go to **Admin → System admins → Emergency account security → Change password**.
2. Enter the current password and the new one (at least 16 characters). Other sessions of the account are ended.
3. Update the vault entry. The change is audited as `auth.passwordChanged` (HIGH).

## Replacing the authenticator

When the authenticator device is lost, replaced or its custodian changes:

1. Sign in (password + current code) and, **within 15 minutes of signing in**, go to
   **Admin → System admins → Emergency account security → Replace the authenticator app**.
2. Enter the password. The old authenticator stops working at once (`auth.totpReset`, HIGH) and DVT shows the
   enrollment screen: add the new setup key and enter the code (`auth.totpEnrolled`, HIGH).
3. Finish enrollment right away: until it is done, the next sign-in needs only the password and is forced into
   enrollment. If the enrollment was interrupted, sign in again immediately and complete it, then rotate the password.

If the authenticator is lost and nobody can sign in with it, an operator with database access can reset it from the
command line (`DELETE FROM "twoFactor" WHERE "userId" = (SELECT id FROM "user" WHERE "authType" = 'LOCAL');`
`UPDATE "user" SET "twoFactorEnabled" = false WHERE "authType" = 'LOCAL';`), which forces enrollment at the next sign-in.
Record why in the incident log; then rotate the password.

## After using it

1. Sign out.
2. Rotate the password (above).
3. The Entra System Admin reviews the audit log (Admin → Audit log, filter `auth.`) and the banner.
