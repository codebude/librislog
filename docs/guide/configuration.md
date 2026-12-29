# Configuration

All configuration is done via environment variables in a `.env` file at the project root.

## Core Settings

| Variable | Description | Default |
|----------|-------------|---------|
| `DATABASE_URL` | SQLite database file path | `sqlite:///./data/librislog.db` |
| `CORS_ORIGINS` | Allowed CORS origins (JSON array or comma-separated) | `["http://localhost", "http://localhost:5173", "http://localhost:4173"]` |
| `LOG_LEVEL` | Logging level (`DEBUG`, `INFO`, `WARNING`, `ERROR`) | `INFO` |
| `API_KEY_ENCRYPTION_KEY` | Secret key for API key encryption (must be real, not placeholder) | Requires 32+ characters |
| `FORWARDED_ALLOW_IPS` | Trusted proxy IPs | `*` |

## Authentication

| Variable | Description | Default |
|----------|-------------|---------|
| `AUTH_COOKIE_NAME` | Session cookie name | `librislog_session` |
| `AUTH_COOKIE_SECURE` | Use secure cookies (HTTPS only) | `false` |
| `AUTH_COOKIE_SAMESITE` | SameSite cookie attribute | `lax` |
| `AUTH_COOKIE_DOMAIN` | Cookie domain | (none) |
| `PASSWORD_LOGIN_ENABLED` | Allow email/password login, "Forgot password?", and password reset | `true` |

Set `PASSWORD_LOGIN_ENABLED=false` once every user has linked single sign-on. The login
page then hides the password form and the three password endpoints return `403`. The
first-admin setup still works, so a fresh instance can always be bootstrapped.

::: warning
Disabling password login is a one-way door until you re-enable it. Existing local accounts
that have no OIDC link can no longer sign in while the flag is off. To recover, set
`PASSWORD_LOGIN_ENABLED=true` and restart the backend.
:::

## Trusted Reverse-Proxy Authentication (Optional)

When a reverse proxy already authenticates users (for example Traefik BasicAuth or an
SSO gateway), LibrisLog can reuse that identity and create a browser session
automatically. The forwarded value is matched against an existing user's email address;
unknown values are ignored and never create accounts.

| Variable | Description | Default |
|----------|-------------|---------|
| `TRUSTED_PROXY_AUTH_ENABLED` | Enable proxy-header authentication | `false` |
| `TRUSTED_PROXY_AUTH_HEADER` | HTTP header carrying the authenticated identity | `X-Forwarded-User` |
| `TRUSTED_PROXY_AUTH_IPS` | Comma/space-separated IP addresses or CIDR ranges allowed to send the header. Empty disables the feature even when enabled. | (none) |
| `TRUSTED_PROXY_AUTH_SECRET` | Optional shared secret the proxy must also send in `X-Trusted-Proxy-Secret`. Empty means no secret is required. | (none) |
| `TRUSTED_PROXY_AUTH_USER_MAP` | Optional `proxy_user=email` pairs, separated by commas or spaces. When set, a forwarded value is translated through the map before the email lookup; values not in the map are used as the email directly. | (none) |

The feature fails closed: if the IP list or the header name is empty, the middleware
logs a warning at startup and stays inactive. `*` in the IP list trusts every client and
is only safe on an isolated network. Invalid IP entries are logged and ignored. CIDR
ranges such as `172.18.0.0/16` are supported, and IPv4-mapped IPv6 addresses are
normalised.

::: warning
Only enable this when LibrisLog is reachable exclusively through the trusted proxy.
Anyone who can connect directly and spoof the header could impersonate a user.

The IP check uses the address LibrisLog sees as the connecting peer. If Uvicorn's
proxy-header handling rewrites that address from `X-Forwarded-For` (controlled by
`FORWARDED_ALLOW_IPS` or `--proxy-headers`), a client can make the request look like it
came from the proxy. In that case, set `TRUSTED_PROXY_AUTH_SECRET` and have the proxy
inject it, or restrict `FORWARDED_ALLOW_IPS` to the proxy's address only.

Other containers on the same Docker network can also reach the backend and present the
header, so use the shared secret in multi-container setups.
:::

Example Traefik labels for a BasicAuth-protected deployment. The BasicAuth user name
can be any proxy username as long as it appears in `TRUSTED_PROXY_AUTH_USER_MAP`:

```yaml
labels:
  - "traefik.http.middlewares.librislog-auth.basicauth.users=alice:$$apr1$$..."
  - "traefik.http.middlewares.librislog-auth.basicauth.headerfield=X-Forwarded-User"
  - "traefik.http.middlewares.librislog-auth-secret.headers.customrequestheaders.X-Trusted-Proxy-Secret=change-me"
  - "traefik.http.routers.librislog.middlewares=librislog-auth,librislog-auth-secret"
  - "traefik.http.services.librislog.loadbalancer.server.port=8000"
```

Traefik only sets the authenticated-user header when `basicauth.headerfield` is
configured; its default is empty. The header value is the BasicAuth user name. If you
do not set `TRUSTED_PROXY_AUTH_USER_MAP`, that name must be the LibrisLog account email.
The BasicAuth and Headers rules must use different middleware names, as in the example
above.

Configure LibrisLog with the proxy's address, the header Traefik sets, and a mapping
from proxy usernames to account emails:

```dotenv
TRUSTED_PROXY_AUTH_ENABLED=true
TRUSTED_PROXY_AUTH_HEADER=X-Forwarded-User
TRUSTED_PROXY_AUTH_IPS=172.18.0.0/16
TRUSTED_PROXY_AUTH_SECRET=change-me
TRUSTED_PROXY_AUTH_USER_MAP=alice=alice@example.com,bob=bob@example.com
```

Mapping keys are matched case-insensitively. A forwarded value that is not present in
the map is treated as an email address, so mixed deployments can map some proxy users
and pass others through directly. Duplicate keys keep the last value and log a warning;
mapping values without an `@` are ignored so a typo is visible in the logs.

::: warning
The pass-through fallback is only safe when the proxy alone decides the username and
users cannot choose arbitrary values. If a user can set their proxy username to another
person's email address, they can be signed in as that person. When proxy usernames are
user-controlled, map every allowed username explicitly.
:::

Email matching is case-insensitive for ASCII addresses.

The IP must be the address LibrisLog sees as the connecting peer (the proxy container),
not the end user's address. With Docker Compose, use the proxy container's static IP or
the Docker network subnet.

With proxy authentication enabled, logging out clears the LibrisLog session, but the
next request from the same proxy signs the user in again. This is expected: access is
controlled by the proxy, not by LibrisLog.

## OIDC (Optional)

| Variable | Description | Default |
|----------|-------------|---------|
| `OIDC_ENABLED` | Enable OIDC authentication (`true`/`false`) | `false` |
| `OIDC_AUTO_REDIRECT` | Redirect the login page straight to the provider. Only effective when `OIDC_ENABLED=true` and `PASSWORD_LOGIN_ENABLED=false`. Failed attempts return to the login page with an error instead of redirecting again. | `false` |
| `OIDC_CLIENT_ID` | OIDC client ID | (none) |
| `OIDC_CLIENT_SECRET` | OIDC client secret | (none) |
| `OIDC_WELL_KNOWN_URL` | OIDC well-known configuration URL | (none) |
| `OIDC_CALLBACK_BASE_URL` | Public origin the browser uses for the OIDC callback routes, for example `https://books.example.com`, without a path. Set it when the backend sees a different host than the browser, such as behind the Vite dev proxy, which rewrites `Host` to `localhost`. Leave it empty (the default) to build the callback URI from the request. | (none) |
| `OIDC_PROVIDER_ID` | Internal identifier that keys the stored account links. Changing it invalidates existing links. | `oidc` |
| `OIDC_PROVIDER_NAME` | Display name of the provider on the login page. | `Single Sign-On` |
| `OIDC_SCOPE` | OAuth scopes requested from the provider. | `openid email profile` |

### Just-in-Time User Provisioning and Account Linking

By default LibrisLog only signs in OIDC identities that are already linked to an account
(manual linking from the profile page). The flags below add the optional automatic flows that
run during the OIDC login callback, in this order:

1. A known `(OIDC_PROVIDER_ID, subject)` link always wins and signs the user in. No other
   lookup happens for that identity.
2. `OIDC_AUTO_LINK_BY_EMAIL=true` links the identity to the existing account with the same
   email address (case-insensitive match).
3. `OIDC_AUTO_CREATE_USERS=true` creates a new account when no account matched. The account
   is SSO-only: it stores no local password at all, so password login cannot succeed for it
   until the owner or an administrator sets one.

| Variable | Description | Default |
|----------|-------------|---------|
| `OIDC_AUTO_CREATE_USERS` | Create a LibrisLog account automatically on the first successful OIDC login when no account matches. | `false` |
| `OIDC_AUTO_LINK_BY_EMAIL` | Link the OIDC identity automatically to the existing account with the same email address. | `false` |
| `OIDC_REQUIRE_VERIFIED_EMAIL` | Require the provider's `email_verified` claim to be exactly the boolean `true` before auto-creating or auto-linking. A missing claim or a string such as `"true"` or `"false"` counts as not verified. | `true` |
| `OIDC_ALLOWED_EMAIL_DOMAINS` | Comma-separated allow-list of email domains for auto-creation and auto-linking, for example `example.com, staff.example.org`. The domain after the last `@` must match one entry exactly (lowercased), so `evil-example.com` never matches `example.com`. Empty means no restriction. | (none) |

::: warning Fail-closed defaults
Both `OIDC_AUTO_CREATE_USERS` and `OIDC_AUTO_LINK_BY_EMAIL` default to `false` so upgrading
an existing instance never unexpectedly opens registration or changes how accounts are
linked. Review both flags before enabling them.
:::

::: warning Account linking security
An account that already has an OIDC link is never re-linked automatically, so a provider
account can never steal an identity that is already bound elsewhere. Only enable
`OIDC_AUTO_LINK_BY_EMAIL` together with `OIDC_REQUIRE_VERIFIED_EMAIL=true` unless your
provider guarantees that email addresses are owned by their users. Combining
`OIDC_AUTO_LINK_BY_EMAIL=true` with `OIDC_REQUIRE_VERIFIED_EMAIL=false` logs a startup
warning.
:::

#### Unlinking and lockout protection

A user who signs in only through single sign-on has no local password, so unlinking the
provider account would lock them out of LibrisLog entirely. The profile page therefore
disables the **Unlink account** button, and `DELETE /api/oidc/unlink` answers `409` with an
explanation, whenever automatic account linking is off and neither path back in is open:
password login is disabled for the instance (`PASSWORD_LOGIN_ENABLED=false`), or the account
has no local password. Setting a password under **Profile > Profile details** re-enables
unlinking, and so does `OIDC_AUTO_LINK_BY_EMAIL=true`, because the next single sign-on login
then re-links the account by its verified email address.

### Configurable Claim Mapping

The claim names LibrisLog reads from the (signature-validated) ID token are configurable. If
an attribute claim (but never the identity claim) is absent from the ID token and JIT
provisioning, auto-linking, or group mapping is enabled, LibrisLog falls back once to the
provider's userinfo endpoint; endpoint values never overwrite ID token claims.

| Variable | Description | Default |
|----------|-------------|---------|
| `OIDC_CLAIM_SUB` | Claim holding the stable external subject. Changing it invalidates existing account links, like changing `OIDC_PROVIDER_ID` does. | `sub` |
| `OIDC_CLAIM_EMAIL` | Claim holding the email address. | `email` |
| `OIDC_CLAIM_NAME` | Claim holding the full display name. | `name` |
| `OIDC_CLAIM_USERNAME` | Claim holding the preferred username. Used as a fallback source for the account's first name; LibrisLog has no separate username field. | `preferred_username` |
| `OIDC_CLAIM_GIVEN_NAME` | Claim holding the given name. | `given_name` |
| `OIDC_CLAIM_FAMILY_NAME` | Claim holding the family name. | `family_name` |

The verification claim itself is always the standard `email_verified` (see
`OIDC_REQUIRE_VERIFIED_EMAIL` above).

### Group-Based Role Mapping

LibrisLog roles are `admin` and `user`. With group mapping enabled, LibrisLog reads the
configured group claim and applies the mapping on every OIDC login, both for new and for
existing linked accounts.

| Variable | Description | Default |
|----------|-------------|---------|
| `OIDC_GROUP_MAPPING_ENABLED` | Enable group-based role assignment and role sync on login. | `false` |
| `OIDC_GROUPS_CLAIM` | Claim holding the group memberships. Only a list of strings is honored; any other value (including a plain string) is treated as no groups. | `groups` |
| `OIDC_GROUP_ROLE_MAPPING` | Comma-separated `group:role` pairs, for example `admins:admin,users:user`. Roles must be `admin` or `user`; invalid or duplicated entries abort startup. Group names are matched exactly and case-sensitively, and may themselves contain colons because the role is the part after the final colon, so `app:admins:admin` maps the group `app:admins` to the `admin` role. | (none) |
| `OIDC_DEFAULT_ROLE` | Role for accounts without a mapped group, and the role of JIT-created accounts when group mapping is disabled. `user` or `admin`; invalid values abort startup. A startup warning is logged when this is `admin`. | `user` |

Behavior and guard rails:

- A group mapped to `admin` wins, then any group mapped to `user`, then `OIDC_DEFAULT_ROLE`.
- Unmapped groups never grant privileges, so privilege escalation through untrusted or
  unexpected claim values is impossible. Only explicitly configured group names matter.
- The role is re-evaluated on every OIDC login, so removing a user from the admin group in
  the identity provider demotes them in LibrisLog on their next login.
- Role sync runs only when the configured groups claim is actually present in the provider
  response (ID token or a successful userinfo fallback). If the claim is absent or the
  userinfo endpoint could not be reached, the sync is skipped and existing roles are left
  untouched, so a transient provider hiccup cannot demote admins. An explicitly present
  empty list `[]` does sync the account down to `OIDC_DEFAULT_ROLE`.
- The last remaining admin is never demoted by group sync. The demotion is an atomic
  conditional database update that only applies while another admin exists, so concurrent
  admin logins, across threads or worker processes, cannot jointly demote every admin. When
  the guard blocks the demotion it is skipped and a warning is logged. Keep at least two
  trusted admins mapped, or fix roles locally: an admin can change roles in the admin user
  editor, and `PASSWORD_LOGIN_ENABLED=true` restores local password sign-in for
  maintenance.
- Recovery notes: JIT-provisioned accounts (including JIT-provisioned admins) have a random
  unusable password, so flipping `PASSWORD_LOGIN_ENABLED=true` only helps accounts whose
  password you actually know. The first-admin `/setup` form is offered only while no admin
  account exists at all; it is not a recovery path while a demoted or unreachable admin
  account still exists.

### Example: Authentik as SSO-only Identity Provider

```dotenv
PASSWORD_LOGIN_ENABLED=false
OIDC_ENABLED=true
OIDC_CLIENT_ID=<Authentik application client ID>
OIDC_CLIENT_SECRET=<Authentik application secret>
OIDC_WELL_KNOWN_URL=https://authentik.example.com/application/o/librislog/.well-known/openid-configuration

OIDC_AUTO_CREATE_USERS=true
OIDC_AUTO_LINK_BY_EMAIL=true
OIDC_REQUIRE_VERIFIED_EMAIL=true
OIDC_ALLOWED_EMAIL_DOMAINS=example.com

OIDC_CLAIM_EMAIL=email
OIDC_CLAIM_NAME=name
OIDC_GROUPS_CLAIM=groups

OIDC_GROUP_MAPPING_ENABLED=true
OIDC_GROUP_ROLE_MAPPING=librislog-admins:admin,librislog-users:user
OIDC_DEFAULT_ROLE=user
```

In Authentik, add a group scope mapping to the LibrisLog provider so the `groups` claim
lists the user's group names, and make sure the provider exposes `email` and
`email_verified` in the ID token. Custom Authentik property mappings can be referenced
through the `OIDC_CLAIM_*` variables.


## Password Reset / Email (Optional)

Password reset is optional. If mail is not configured, the "Forgot password?" link on the login page still appears, but no reset email is sent. A warning is logged at startup when mail is not configured.

| Variable | Description | Default |
|----------|-------------|---------|
| `MAIL_SERVER` | SMTP server hostname (e.g. `smtp.gmail.com`). Leave empty to disable password reset emails. | (none) |
| `MAIL_PORT` | SMTP server port | `587` |
| `MAIL_USERNAME` | SMTP username (leave empty for unauthenticated relay) | (none) |
| `MAIL_PASSWORD` | SMTP password | (none) |
| `MAIL_FROM` | Sender email address | (none) |
| `MAIL_FROM_NAME` | Sender display name | `LibrisLog` |
| `MAIL_STARTTLS` | Use STARTTLS (`True`/`False`) | `True` |
| `MAIL_SSL_TLS` | Use implicit SSL/TLS (`True`/`False`) | `False` |
| `PUBLIC_APP_URL` | Public URL of the frontend. Required for password reset emails; needed for OIDC redirects in split-origin (local dev) setups. Leave empty when the backend serves the frontend. A loopback URL such as `http://localhost:5173` is ignored for non-local requests so older `.env` files do not redirect production users to localhost. | (none) |
| `PASSWORD_RESET_TOKEN_MAX_AGE` | Reset token validity in seconds | `3600` (1 hour) |

::: tip Local Development
For local development, use [Mailpit](https://github.com/axllent/mailpit) (included in `docker-compose.dev.yml`):

```bash
MAIL_SERVER=localhost
MAIL_PORT=1025
MAIL_STARTTLS=False
MAIL_SSL_TLS=False
MAIL_USERNAME=
MAIL_PASSWORD=
MAIL_FROM=noreply@localhost
```

The Mailpit web UI is available at http://localhost:8025 to inspect sent emails.
:::

## Book Import Sources

Every search source can be switched on or off individually. At least one source must be
able to answer: if every source is disabled, or the only enabled ones are Hardcover and
Google Books without their credentials, the backend refuses to start and logs an error
naming the variables to set.

| Variable | Description | Built-in default | Recommended |
|----------|-------------|------------------|-------------|
| `OPEN_LIBRARY_IMPORT_SEARCH_ENABLED` | Query Open Library | `true` | `true` |
| `BNF_IMPORT_SEARCH_ENABLED` | Query BnF (French national library), title and ISBN | `true` | `true` |
| `INVENTAIRE_IMPORT_SEARCH_ENABLED` | Query Inventaire.io, ISBN only | `true` | `true` |
| `LIBRARY_OF_CONGRESS_IMPORT_SEARCH_ENABLED` | Query the Library of Congress, title and ISBN | `true` | depends, see below |
| `DNB_IMPORT_SEARCH_ENABLED` | Query the Deutsche Nationalbibliothek (German National Library), title and ISBN | `true` | `true` |
| `HARDCOVER_IMPORT_SEARCH_ENABLED` | Query Hardcover.app (also needs `HARDCOVER_APP_API_TOKEN`) | `true` | `false` unless a token is set |
| `GOOGLE_BOOKS_IMPORT_SEARCH_ENABLED` | Allow the Google Books fallback (also needs `GOOGLE_BOOKS_API_KEY`) | `true` | `false` unless a key is set |
| `GOOGLE_BOOKS_API_KEY` | Google Books API key (see [API Keys](/guide/api-keys)) | empty | (none) |
| `HARDCOVER_APP_API_TOKEN` | Hardcover.app API token (see [API Keys](/guide/api-keys)) | empty | (none) |

The built-in default is `true` for every source, so upgrading never silently drops a
source that worked before these switches existed. `.env.example` sets the two keyed
sources to `false`, which is what you want unless you have configured a key or token.

BnF, Inventaire, the Library of Congress, and the German National Library need no API key
and are enabled by default.

**Hardcover and Google Books cannot answer without credentials.** Either way they are
handled the same way: if the switch is on and the key or token is empty, the source is
reported as skipped in the search progress list and no request is sent, so it never
slows a search down. To use either, set its credential and keep the switch on:

```bash
GOOGLE_BOOKS_API_KEY=your-key
GOOGLE_BOOKS_IMPORT_SEARCH_ENABLED=true
```

Inventaire answers ISBN lookups only; it has no title search, so on a title search it is
reported as skipped. Google Books runs last, only when every other enabled source
returned nothing. Setting `GOOGLE_BOOKS_IMPORT_SEARCH_ENABLED=false` also turns off the
on-demand **Search Google Books too** button.

> **Warning:** The Library of Congress SRU endpoint (`http://lx2.loc.gov:210/LCDB`) is
> only reachable over **plain HTTP**. Queries are therefore unencrypted and can be
> observed or altered on the network path. It is the official, documented LC SRU server
> and returns public bibliographic data only, but set
> `LIBRARY_OF_CONGRESS_IMPORT_SEARCH_ENABLED=false` if unencrypted egress to port 210
> is not acceptable in your environment. The other sources are all HTTPS.

## Profile Pictures

| Variable | Description | Default |
|----------|-------------|---------|
| `AVATARS_DIR` | Directory for uploaded and cached OIDC profile pictures. Keep it under `DATA_DIR` so full backups include it. | `./data/avatars` |
| `AVATAR_MAX_UPLOAD_MB` | Maximum size of an uploaded avatar image | `10` |
| `AVATAR_MAX_DIMENSION` | Maximum width and height of a stored avatar, in pixels | `512` |
| `AVATAR_QUALITY` | WebP quality used when normalising avatars (1-100) | `90` |
| `AVATAR_FETCH_TIMEOUT_SECONDS` | Timeout when downloading an OIDC picture | `10` |
| `AVATAR_FETCH_MAX_BYTES` | Maximum bytes one OIDC picture download may fetch in total, across all of its redirects | `20000000` |

## Cover Scraping

| Variable | Description | Default |
|----------|-------------|---------|
| `COVERS_DIR` | Directory for cached cover images | `./data/covers` |
| `THALIA_COVER_SEARCH_ENABLED` | Enable Thalia cover search | `false` |

> **Disclaimer:** Enabling Thalia cover search uses automated scraping of thalia.de. This likely violates their Terms of Service. The app ships with this feature disabled by default. Enable it only for research purposes and at your own risk. Do not use in production.

## Dashboard

| Variable | Description | Default |
|----------|-------------|---------|
| `DASHBOARD_QUOTE_ENABLED` | Enable dashboard quote | `true` |
| `DASHBOARD_QUOTE_URL` | Quote API endpoint | `https://motivational-spark-api.vercel.app/api/quotes/random` |
| `DASHBOARD_QUOTE_CACHE_TTL` | Quote cache time-to-live (seconds) | `86400` |

## Telemetry

LibrisLog sends minimal, anonymous installation telemetry (see [Telemetry](/guide/telemetry)) to understand how many installations exist and on which platforms they run. It is an installation census. No user, book, reading, or host data is ever collected.

The telemetry server is open source ([github.com/codebude/librislog-telemetry](https://github.com/codebude/librislog-telemetry)) and the aggregated results are public at [metrics.librislog.app](https://metrics.librislog.app/).

| Variable | Description | Default |
|----------|-------------|---------|
| `TELEMETRY_DISABLED` | Disable all telemetry (`true`/`false`) | `false` |
| `TELEMETRY_ENDPOINT` | Telemetry API endpoint | `https://metrics.librislog.app/api/telemetry` |
| `TELEMETRY_TIMEOUT_SECONDS` | HTTP timeout for telemetry requests | `10` |

To opt out entirely:

```bash
TELEMETRY_DISABLED=true
```

## Frontend

### Run Time

| Variable       | Description                                                                                                                        |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `BACKEND_ADDR` | Configures the upstream address for the Nginx webserver. For the default `docker-compose.yml` this is set to `http://backend:8000`. **NOTE**: Remove trailing `/` as they might interfere with NGINXs routing behavior. |

### Build Time

| Variable                | Description                                           | Default |
| ----------------------- | ----------------------------------------------------- | ------- |
| `PUBLIC_DEFAULT_LOCALE` | Default UI language (`en`, `de`, `zh`, `es`, or `fr`) | `en`    |

## Import Limits

| Variable | Description | Default |
|----------|-------------|---------|
| `MAX_IMPORT_FILE_SIZE_MB` | Maximum import file size (MB) | `100` |
| `MAX_IMPORT_ROW_COUNT` | Maximum import row count | `10000` |

## Validation Rules

- `API_KEY_ENCRYPTION_KEY` must be a real secret key (minimum 32 characters). Do not use the placeholder value from `.env.example`. If left as placeholder or set to a weak value, API key creation will fail.
- When `OIDC_ENABLED=true`, all three OIDC variables must be set.
- `OIDC_DEFAULT_ROLE` must be `user` or `admin`, every `OIDC_GROUP_ROLE_MAPPING` entry must be a `group:admin` or `group:user` pair, every `OIDC_CLAIM_*` and `OIDC_GROUPS_CLAIM` must be non-empty, and every `OIDC_ALLOWED_EMAIL_DOMAINS` entry must be a bare domain. Any of these set to an invalid value stops the backend from starting.
- `GOOGLE_BOOKS_API_KEY` and `HARDCOVER_APP_API_TOKEN` are optional. See [API Keys](/guide/api-keys) for how to obtain them. The app runs fine without them using Open Library, BnF, Inventaire, the Deutsche Nationalbibliothek, and the Library of Congress. `.env.example` sets `HARDCOVER_IMPORT_SEARCH_ENABLED` and `GOOGLE_BOOKS_IMPORT_SEARCH_ENABLED` to `false`; set either to `true` once its credential is configured.
- At least one book import source must be able to answer. Disabling every source, or enabling only Hardcover and Google Books without their credentials, stops the backend from starting.

## Example .env

```bash
DATABASE_URL=sqlite:///./data/librislog.db
CORS_ORIGINS=["http://localhost", "http://localhost:5173", "http://localhost:4173"]
LOG_LEVEL=INFO
API_KEY_ENCRYPTION_KEY=  # CHANGE ME: generate with `openssl rand -base64 32`
FORWARDED_ALLOW_IPS=*

AUTH_COOKIE_NAME=librislog_session
AUTH_COOKIE_SECURE=false
AUTH_COOKIE_SAMESITE=lax

GOOGLE_BOOKS_API_KEY=your-google-books-api-key
HARDCOVER_APP_API_TOKEN=your-hardcover-token

COVERS_DIR=./data/covers
AVATARS_DIR=./data/avatars
AVATAR_MAX_UPLOAD_MB=10
AVATAR_MAX_DIMENSION=512
AVATAR_QUALITY=90
AVATAR_FETCH_TIMEOUT_SECONDS=10
AVATAR_FETCH_MAX_BYTES=20000000
THALIA_COVER_SEARCH_ENABLED=false

DASHBOARD_QUOTE_ENABLED=true
DASHBOARD_QUOTE_URL=https://motivational-spark-api.vercel.app/api/quotes/random
DASHBOARD_QUOTE_CACHE_TTL=86400

PUBLIC_DEFAULT_LOCALE=en
MAX_IMPORT_FILE_SIZE_MB=100
MAX_IMPORT_ROW_COUNT=10000

# Password reset (optional — leave empty to disable)
MAIL_SERVER=
MAIL_PORT=587
MAIL_USERNAME=
MAIL_PASSWORD=
MAIL_FROM=
MAIL_FROM_NAME=LibrisLog
MAIL_STARTTLS=True
MAIL_SSL_TLS=False
# Required for password reset emails. Also needed when the frontend runs on a
# different origin than the backend (local dev: http://localhost:5173).
PUBLIC_APP_URL=
PASSWORD_RESET_TOKEN_MAX_AGE=3600
```