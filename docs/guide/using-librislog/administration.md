# Administration

> [!IMPORTANT]
> The administration page is available only to users with the **admin** role. Regular users cannot access it.

![Users tab](/screenshots/admin-users.png)

## Users

### Creating a User

Admins can create new user accounts with either the `user` or `admin` role. The password must meet the complexity requirements displayed in the form.

### Editing a User

Click "Edit" next to a user to change their name, email, password, or role. You cannot change your own admin role to prevent accidental lockout.

### Seeing How a User Signs In

Every row of the user list shows a **Sign-in** line with a badge for each method the account
can currently use: **Password** when a local password is stored, and **SSO** when the account
owns a single sign-on link. An account that has neither (a single sign-on account whose link
was removed before it ever got a password, for example) shows a quiet **None** badge, so you
can see at a glance that nobody can sign in as that account. Hover a badge for the detail.

This is what to check before [disabling password login](#disabling-password-login) or before
removing someone's password: only the accounts with no method left need attention.

### Deleting a User

Click "Delete" to remove a user account. You cannot delete your own account from this page — use the **Profile → Danger Zone** instead.

## External Authentication

LibrisLog can run with single sign-on (OIDC), trusted reverse-proxy authentication, or
both. The methods are independent, so a deployment can keep password login as a fallback
or turn it off entirely.

### Disabling Password Login

Set `PASSWORD_LOGIN_ENABLED=false` in the backend environment to hide the email/password
form and "Forgot password?" link. `POST /api/auth/login`, `/api/auth/forgot-password`, and
`/api/auth/reset-password` then return `403`. The first-admin setup remains available so a
new instance can be bootstrapped.

Before disabling password login, make sure every user has linked their OIDC account:
the **Sign-in** line in **Administration → Users** shows which accounts already have an
**SSO** badge and which still depend on a password. Admin-created users without an OIDC
link cannot sign in while password login is disabled. If you get locked out, set
`PASSWORD_LOGIN_ENABLED=true` and restart the backend.

Set `OIDC_AUTO_REDIRECT=true` to send visitors straight to the provider instead of
showing the login page. This only takes effect while password login is disabled; a failed
attempt returns to the login page with the error instead of redirecting again.

For account management, admins can still create users and set passwords through
**Administration → Users**. These actions do not enable password login while the flag
is off; they only store the password for later use or recovery. The profile password
field is hidden while password login is disabled.

### Trusted Reverse-Proxy Authentication

With `TRUSTED_PROXY_AUTH_ENABLED=true`, LibrisLog trusts an HTTP header set by a reverse
proxy such as Traefik BasicAuth and signs the matching user in automatically. See
[Configuration → Trusted Reverse-Proxy Authentication](/guide/configuration#trusted-reverse-proxy-authentication-optional)
for the variables and a Traefik example.

Things to keep in mind:

- The forwarded value is matched against an existing user's email address
  (case-insensitive). Set `TRUSTED_PROXY_AUTH_USER_MAP` to translate proxy usernames to
  account emails, for example `alice=alice@example.com,bob=bob@example.com`. Values not
  present in the map are used as the email directly. Only rely on that fallback when the
  proxy controls the username and users cannot set it to arbitrary email addresses;
  otherwise map every allowed username. Unknown values are ignored; accounts are never
  created automatically.
- Only requests from the configured `TRUSTED_PROXY_AUTH_IPS` are honored. Never expose the
  backend directly to clients that could spoof the header.
- When Uvicorn's proxy-header handling rewrites the connecting address from
  `X-Forwarded-For`, set `TRUSTED_PROXY_AUTH_SECRET` and have the proxy inject it, or
  restrict `FORWARDED_ALLOW_IPS` to the proxy only. Other containers on the same Docker
  network can present the header, so the secret is recommended there too.
- Because the proxy owns authentication, logging out of LibrisLog does not end the proxy
  session. The next request signs the user back in. Use the proxy's logout to switch users.
- On a shared browser, a change of proxy user replaces the LibrisLog session with the new
  user on the next request.

## Backup & Restore

![Backup and Restore tab](/screenshots/admin-backup.png)

### Creating a Backup

Downloads a ZIP archive containing the SQLite database, cover images, profile pictures, and import temp files. This is a complete snapshot of your library, users, and settings.

### Restoring a Backup

Upload a previously downloaded `.zip` backup file to restore the database. The app validates the backup before applying it. Backups from older versions are automatically migrated to the current schema on restore.

A backup whose database carries no schema version row (`alembic_version`) is stamped at the current version instead of migrated, so no migration runs on it. The automatic data repairs then run directly after that stamping, so unreadable values in such a backup, for example a `book.medium` the application cannot read, are corrected during the restore instead of surfacing as error pages afterwards. The repairs are idempotent and leave valid values alone, so restoring the same backup twice changes nothing the second time, and the server log reports how many rows were corrected.

::: warning
Restoring overwrites all current data. Create a fresh backup first if you want to preserve your current library.
:::

After a successful restore, all existing browser sessions are invalidated, including the session of the admin who performed the restore. Users who sign in with a password or via OIDC must authenticate again. API keys are unaffected. With trusted proxy authentication enabled, the next request from the forwarded identity may automatically recreate a browser session. A failed restore that is rolled back does not invalidate existing sessions.

### Automating Backups

The backup endpoint is accessible via the REST API, making it easy to automate with cron (or any scheduler).

First, [create an API key](/api/#creating-an-api-key) with the admin user. Then use it in a cron script:

```bash
#!/usr/bin/env bash
# Save as /etc/cron.daily/librislog-backup or add to crontab

API_KEY="lsk_your-key-here"
URL="http://localhost:8000/api/admin/backup"
DEST="/var/backups/librislog"

mkdir -p "$DEST"
curl -s -H "X-API-Key: $API_KEY" -o "$DEST/librislog-$(date +%F).zip" "$URL"

# Keep only the last 30 backups
find "$DEST" -name 'librislog-*.zip' -mtime +30 -delete
```

Crontab entry (daily at 3am):

```
0 3 * * * /path/to/backup-script.sh
```

The API returns a ZIP archive containing the SQLite database, cover images, profile pictures, and import temp files. No separate database dump step is needed.

## Background Maintenance

A periodic maintenance task runs automatically every hour. It performs:

- **Cover cache cleanup** — Removes orphaned cover images from disk that are no longer referenced by any book. Files modified within the last 60 minutes are preserved to avoid deleting covers that were just uploaded but not yet linked to a book entry.
- **Avatar cleanup**: Removes orphaned profile picture files from `AVATARS_DIR` that are no longer referenced by a `user_image` row. The same 60-minute grace period protects freshly uploaded files.
