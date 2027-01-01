# Profile

The profile page is your personal settings hub. Access it by clicking your avatar or name in the top-right corner and selecting "Profile".

![Profile page](/screenshots/profile.png)

## Profile Information

Update your first name, last name, or password. The password field is optional — leave it blank to keep your current password. A password strength indicator and complexity requirements are shown below the input.

::: tip Forgot your password?
If you have forgotten your password and mail is configured, click the **"Forgot password?"** link on the login page. Enter your email address and a reset link will be sent to you. The link is valid for one hour and can only be used once. After a successful reset, all existing sessions are invalidated and you will need to log in again.

This feature requires SMTP settings to be configured — see [Configuration](/guide/configuration#password-reset-email-optional).
:::

## Profile Picture

The **Profile Picture** section shows a large preview and three selectable source cards:

1. **Animal avatar**: the generated avatar used by default. Existing accounts keep this avatar after upgrading.
2. **OIDC picture**: the picture provided by your OIDC provider, cached locally and refreshed automatically at each OIDC login.
3. **Uploaded picture**: an image you upload from your computer.

Choose a source by selecting its card. The animal avatar is always available. The OIDC and uploaded cards are enabled once the corresponding image exists. The selected card is highlighted, and the preview updates immediately after the source changes.

### Uploading a picture

Click **Upload picture** and choose a PNG, JPEG, or WebP file. The cropper opens with a circular mask that matches the round avatar used across LibrisLog. Drag the image to reposition it, use the zoom buttons to change the scale, and resize the circle to frame the crop. **Reset** returns both the image and the mask to their starting position.

Click **Save picture** to upload the result. The server validates the image, resizes it to at most 512 pixels, strips metadata, and stores it as WebP. Uploaded pictures are stored under `AVATARS_DIR`. Use **Remove uploaded picture** to delete the file and fall back to the OIDC picture or the animal avatar.

### OIDC pictures

When you link an OIDC account, LibrisLog caches the provider's `picture` claim if present. While the OIDC picture is the selected avatar, it is refreshed automatically on every OIDC login. If the provider temporarily omits the picture, the cached image is kept. Use **Refresh OIDC picture** to fetch it again without signing out.

A `picture` URL that redirects is followed one hop at a time, up to three hops, so a provider sending the download to a CDN or to a second path on its own host still gets its picture cached. Each hop is checked with the same URL rules as the first one before it is requested: HTTPS only, no embedded credentials, and no address the server may not reach. The trusted-host allowance covers your provider's own host, not any private address. A longer chain, a hop that fails a check, or a download passing `AVATAR_FETCH_MAX_BYTES` in total is refused and logged, and signing in continues without a refreshed picture.

Unlinking OIDC removes the cached OIDC picture and falls back to your uploaded picture, or to the animal avatar when no upload exists.

### Profile picture settings

| Setting | Purpose |
|---|---|
| `AVATARS_DIR` | Directory for uploaded and cached OIDC pictures. Keep it under `DATA_DIR` so full backups include it. |
| `AVATAR_MAX_UPLOAD_MB` | Maximum size of an uploaded image. |
| `AVATAR_MAX_DIMENSION` | Maximum stored width and height. |
| `AVATAR_QUALITY` | WebP quality used when normalising avatars. |
| `AVATAR_FETCH_TIMEOUT_SECONDS` | Timeout for downloading an OIDC picture. |
| `AVATAR_FETCH_MAX_BYTES` | Maximum bytes one OIDC picture download may fetch in total, across all of its redirects. |

See [Configuration → Profile Pictures](/guide/configuration#profile-pictures) for defaults and examples.

## Language

Switch the UI language between available locales. The change applies immediately after saving.

## Timezone

Set your preferred timezone for date/time displays (e.g., for the calendar heatmap and progress log timestamps). Your browser's detected timezone is shown as a reference. Saving a timezone pins that choice, including UTC, so the app will not replace it with the detected zone on the next login. Use **Use detected timezone** to switch back to automatic detection, which follows the browser's zone on each login. Accounts that never saved a timezone follow the detected zone automatically.

## Date Input Behavior

Both date preferences live together in the **Date Settings** card on your profile page, under the **Date Input Behavior** and **Reading Date Automation** option groups. Each group saves on its own.

Date fields use separate day, month, and year segments in the order and punctuation of your browser locale. By default, each segment stays selected until you move to another one with Tab, the arrow keys, or a tap. This preserves predictable keyboard entry.

Enable **Advance to the next segment automatically** in the **Date Input Behavior** group if you prefer to type a complete date without selecting each segment. A completed segment advances to the next one automatically. A single day digit above 3 or month digit above 1 is zero-padded before advancing, so typing `9` produces `09` and moves on. Deletion, cut, and undo never move focus. The calendar picker, whole-date paste and copy, and validation work in both modes.

This preference is stored per user and applies to reading dates, reading-session dates, statistics custom ranges, and expiration date fields. It is disabled for new and existing accounts until you opt in.

## Theme

Choose a custom DaisyUI theme from the swatch grid. Each tile previews the theme's surfaces and accent colors, and picking one applies it immediately. Press **Save** to keep it on your profile; leaving the page without saving restores the previous theme.

The grid groups the four [Catppuccin](https://catppuccin.com/palette/) flavors (Latte, Frappé, Macchiato, Mocha) above the built-in DaisyUI themes. Latte is a light flavor, the other three are dark.

## Reading Goals

Set personal reading targets that are tracked on the dashboard's **Reading Streaks & Goals** section:

| Goal | Default target |
|---|---|
| Pages per Day | 20 |
| Pages per Month | 300 |
| Books per Month | 2 |
| Books per Year | 25 |

Every goal is **disabled by default**. Toggle a goal on and set its target (at least 1) — enabled goals then appear as progress cards on the dashboard. Saving shows a confirmation notification like the other settings sections.

The **"Show reading streaks & goals on dashboard"** switch above the goals disables or re-enables the entire streaks & goals section on the dashboard.

See [Dashboard → Reading Streaks & Goals](/guide/using-librislog/dashboard#reading-streaks-goals) for details on how streaks and goal progress are calculated.

## Reading Date Automation

By default, LibrisLog fills in missing reading dates when you change a book's status:

- Moving a book to **Currently Reading** sets its start date to the current date and time if no start date exists.
- Moving a book to **Read** or **Did Not Finish** sets its finish date to the current date and time if no finish date exists.

Existing dates entered by you are preserved and are never overwritten automatically.

You can disable these behaviors independently in the **Reading Date Automation** group of the **Date Settings** card on your profile. When disabled, the status still changes, but the corresponding date remains empty. This is useful when you know a book's status but do not know when you started or finished it.

Books without the relevant dates are omitted from date-based views and calculations, such as the reading timeline, finished-books-by-month charts, reading duration, and date-based goals. They remain included in status-based totals, such as the number of books marked **Read**.

Disabling automation does not remove existing dates or disable date-conflict protection. It only prevents LibrisLog from creating a missing date automatically.

## URL/Profile Sharing

Create a read-only public view of your reading profile and share it with a URL. The shared page does not expose editing controls, notes, blurbs, or your email address.

### Create a Profile URL

1. Open **Profile** and scroll to **Share Profile**.
2. Click **Create New URL**.
3. Enter a name for the link, such as `Friends & family`.
4. Choose who can access it:
   - **Everyone** — anyone with the URL can view the profile, without logging in.
   - **Logged-in users only** — viewers must be signed in to LibrisLog.
5. Under **Content**, select the profile sections to share. **Profile picture** is its own toggle and is off by default for backward compatibility. **Reviews** is off by default as well: switching it on shares the reviews you wrote, for every book you reviewed, and nothing else. See [Review](/guide/using-librislog/library#review). Statistics can be enabled separately and configured by group.
6. Choose the language for this URL. The public page uses the link's language independently of your viewer's current UI language.
7. Under **Validity**, leave the link unlimited or set an expiration date.
8. Save the link.

The complete URL is shown once after creation. Copy it immediately or open it in a new tab. For security, the full token is not shown in the link list unless you explicitly reveal it through the link actions.

### Manage Existing URLs

Each link appears in the **Share Profile** list with its name, access level, status, token prefix, and expiry information. The available actions are:

- **Copy link** — copy the URL to the clipboard.
- **Open link** — open the read-only profile page in a new tab.
- **Edit** — change the access level, shared sections, statistics, language, or expiry date.
- **Delete** — revoke the link immediately. Anyone using it will lose access.

Treat an **Everyone** URL like a public page: anyone who receives it can view the selected information until the link expires or is deleted. Create separate links when you want different audiences or different languages.

### What a Shared Page Shows for Reviews

With the **Reviews** section switched on, the shared page lists your reviews as
compact cards, two side by side on a wide screen. Each card carries the book
cover, title, authors and rating, the review headline if you wrote one, the date
the review last changed, and a short line taken from the start of the review.
Nothing else of the review is on the page: the body is not rendered there, and
neither is the quote.

A review you flagged as containing spoilers shows a **Contains spoilers** label
in place of that line, so its opening words stay off the page as well. The card
opens the review either way.

**Read review** on a card opens the full review in a dialog: the rendered
Markdown, the quote, and the date. A review you flagged waits behind a **Show
review** button inside that dialog, and a passage wrapped in `||double pipes||`
stays blurred until the visitor clicks it. The dialog closes with Escape, with a
press on the backdrop, or with either **Close** control, and keeps a keyboard
reader inside it while it is open.

Only four reviews are on the page at first. **Load more** adds the next four, and
keeps going until every review you wrote is listed.

## API Keys

Create and manage API keys for headless access to the REST API. Each key can have an optional description. Keys are shown once at creation — copy it immediately, as it cannot be retrieved later.

See the [API Keys guide](/guide/api-keys) for detailed setup instructions.

## Embed Tokens

Create scoped embed tokens for iframe dashboard integrations (e.g. Homarr). Each token can have an optional name and a comma-separated list of allowed origins. You can also configure an expiry date.

To create a token:

1. Enter a name for your token.
2. Optionally restrict allowed origins (comma-separated URLs). Leave empty for wildcard access.
3. Click **Add token**.
4. **Copy the displayed token immediately** — it is shown only once.

Existing tokens can be **rotated** (revokes the old token and creates a new one with the same settings) or **deleted** from the list.

See the [Embed API](/api/integrations/embed-api) integration guide for usage
details and a list of supported dashboard integrations.

## Data Management

Three data management tools are available:

- **Import / Export** — Export your library as JSON, CSV, or ZIP, or import from the Goodreads or Bookstats presets, Excel (XLSX), or generic CSV/JSON with field mapping and Python transforms. See [Import & Export](/guide/using-librislog/import-export).
- **Data Hygiene** — Find books with missing metadata and batch-update them. See [Data Hygiene](/guide/using-librislog/data-hygiene).
- **Mass Tag Editor** — Add or remove tags on many books at once. See [Mass Tag Editor](/guide/using-librislog/mass-tag-editor).

## OIDC

If the instance has OIDC authentication enabled, you can link or unlink your account to an external identity provider.

## Danger Zone

Two irreversible actions are available:

### Reset My Data

Deletes all your books, reading progress, and tags. Your account and profile settings are preserved. Type the confirmation phrase to enable the button.

### Delete Account

Permanently deletes your account and all associated data. Type the confirmation phrase to enable the button. After deletion, you are redirected to the login page.
