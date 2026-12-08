# Microsoft Entra ID setup

SPEC_PHASE2 §3.1, §3.4, §11. DVT signs people in with Microsoft Entra ID (OpenID Connect, authorization-code flow)
and reads the directory with Microsoft Graph to find people and keep their status in sync. One app registration
serves both. Placeholders: `<DVT_HOSTNAME>`, `<TENANT_ID>`.

## 1. Register the application

1. Entra admin center → **Identity → Applications → App registrations → New registration**.
2. **Name:** `DVT – Data Validation Tool`.
3. **Supported account types:** *Accounts in this organizational directory only (single tenant)*.
   DVT accepts only users of `ENTRA_TENANT_ID`; tokens from any other tenant are refused.
4. **Redirect URI:** platform *Web*, value `https://<DVT_HOSTNAME>/api/auth/callback/microsoft`.
   For local development also add `http://localhost:3000/api/auth/callback/microsoft`.
5. After creating it, note the **Application (client) ID** → `ENTRA_CLIENT_ID` and the
   **Directory (tenant) ID** → `ENTRA_TENANT_ID`.

## 2. Client secret

**Certificates & secrets → Client secrets → New client secret**, 12 or 24 months. Copy the **value** (not the ID)
into Secrets Manager as `dvt/entra-client-secret` → `ENTRA_CLIENT_SECRET`. Put a reminder in the team calendar a
month before it expires: when it expires, nobody can sign in with Microsoft (the break-glass account still works).

Rotation: add a second secret, update `dvt/entra-client-secret`, redeploy (or restart) the ECS service, then delete
the old secret.

## 3. API permissions (admin consent required)

| Permission | Type | Used for |
|------------|------|----------|
| `openid`, `profile`, `email` | Delegated | Sign-in: object ID (`oid`), tenant (`tid`), name, email |
| `User.Read.All` | **Application** | People picker (search by name/email) and the daily sync (enabled/disabled, deleted, name, job title, department) |

Then **Grant admin consent for <organization>**. DVT never calls Graph with a user's token and does not store
users' access or refresh tokens; Graph is called only with the app's own client-credentials token.

## 4. Who can sign in

1. **Enterprise applications → DVT → Properties → Assignment required? = Yes.**
2. **Users and groups → Add user/group**: assign the people (or a group such as `DVT Users`) allowed to use DVT.

People who are not assigned are stopped by Entra before reaching DVT. Assigned people who are not members of any
business unit land on `/no-access` until a BU Owner/Admin adds them (or the System Admin creates their BU).

DVT matches people by **object ID + tenant ID**, never by email, so renaming someone's email does not change who
they are in DVT.

## 5. DVT configuration

| Variable | Value |
|----------|-------|
| `ENTRA_TENANT_ID` | Directory (tenant) ID |
| `ENTRA_CLIENT_ID` | Application (client) ID |
| `ENTRA_CLIENT_SECRET` | Client secret value (Secrets Manager) |
| `BETTER_AUTH_URL` | `https://<DVT_HOSTNAME>` (must match the redirect URI) |
| `DVT_BOOTSTRAP_SYSTEM_ADMIN_OID` | Object ID of the Entra System Admin (the CIO), applied on first boot while the slot is empty |
| `DVT_ENTRA_SYNC_CRON` | Daily directory sync, default `15 2 * * *` (UTC) |

The container needs outbound HTTPS to `login.microsoftonline.com` and `graph.microsoft.com` (`docs/deploy-aws.md` §5).

## 6. Check it works

1. **Admin → Settings and status** shows the directory as reachable and the last sync result.
2. Sign in at `https://<DVT_HOSTNAME>/login` with the CIO's account: you land on the start page as System Admin.
3. In **Admin → Business units**, create a BU and pick its Owner with the people picker.
4. Sign in as that Owner (another browser profile): the BU appears.

## 7. Directory sync

Every day at `DVT_ENTRA_SYNC_CRON` DVT looks up every Entra user it knows:

- **Deleted or disabled in Entra** → DVT status `DISABLED`, all sessions deleted at once, event `user.disabledByEntraSync`.
- **Enabled again in Entra** → re-enabled in DVT, but only if the sync was what disabled them; a user deactivated by a
  DVT admin stays deactivated.
- Name, email, job title and department are refreshed.
- A Graph failure for one user skips that user until the next day; a total failure records `directory.syncFailed`.

## Manual release checks (SPEC_PHASE2 §12)

- An Entra user who is **not assigned** to the app cannot sign in.
- An assigned user with no membership lands on `/no-access`; after an Owner adds them, they see the BU.
- Disabling a user in Entra removes their DVT access after the next daily sync (Admin → Settings and status shows when it last ran).

## Troubleshooting

| Symptom | Cause / fix |
|---------|-------------|
| `AADSTS50011` redirect URI mismatch | The redirect URI must be exactly `https://<DVT_HOSTNAME>/api/auth/callback/microsoft` and `BETTER_AUTH_URL` must use the same host. |
| `AADSTS50105` user not assigned | Expected for unassigned people; assign them (§4). |
| `AADSTS7000215` invalid client secret | The **value** was not copied, or it expired: create a new one (§2). |
| People picker says "Directory unavailable" | Missing `User.Read.All` (Application) or admin consent; or no outbound HTTPS to `graph.microsoft.com`. |
| Everyone lands on `/no-access` | Nobody has a membership yet: the System Admin creates a BU and its Owner first. |
