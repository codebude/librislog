# Release Notes

All LibrisLog releases, newest first — what's new, what was fixed, and anything you need to know before upgrading.

> **Upgrading:** releases are backwards compatible. Database migrations run automatically when the container starts (`alembic upgrade head`), so upgrading is a drop-in replacement. We always recommend [taking a backup](/guide/using-librislog/administration#backup-restore) before an upgrade.

You can also browse the [GitHub Releases](https://github.com/codebude/librislog/releases) page and the [full changelog](https://github.com/codebude/librislog/commits/main).

## Latest Release

::: tip ⭐ v1.14.0 - Reviews, Decimal Ratings, OIDC Provisioning & Fixes
LibrisLog v1.14.0 adds a Markdown review per book with spoiler controls and an optional **Reviews** section on shared profiles, decimal star ratings in 0.1 steps with partial star fill, a "Not owned anymore" possession state, and a quick "Mark as read" action on library cards. Single sign-on gains opt-in user provisioning, configurable claim names, and group-based role mapping, plus sign-in badges in the admin user list and unlink lockout protection. Notable fixes make account deletion remove every row the account owned and sign out all browser sessions after a backup restore. Three database migrations run automatically on startup.
:::

### All releases

| Version | Date | Type |
|---|---|---|
| [Unreleased](#unreleased-series-and-volume-fields-optional-automatic-date-input-missing-metadata-lookup-import-duplicate-detection-data-hygiene-integrity-fixes) | Unreleased | In development |
| [v1.14.0](#v1-14-0-reviews-decimal-ratings-oidc-provisioning-fixes) | 2026-12-21 | Feature release |
| [v1.13.0](#v1-13-0-catppuccin-themes-picker-and-collapsible-sidebar) | 2026-11-05 | Feature release |
| [v1.12.1](#v1-12-1-dst-chart-timezone-fixes) | 2026-11-03 | Maintenance |
| [v1.12.0](#v1-12-0-mass-tag-editor-profile-pictures-authentication-methods) | 2026-11-02 | Feature release |
| [v1.11.0](#v1-11-0-reading-sessions-re-reads) | 2026-10-24 | Feature release |
| [v1.10.0](#v1-10-0-more-book-sources-upgrades) | 2026-10-18 | Feature release |
| [v1.9.0](#v1-9-0-smarter-import-search-input-ux) | 2026-09-15 | Feature release |
| [v1.8.0](#v1-8-0-camera-zoom-control-optional-telemetry) | 2026-09-02 | Feature release |
| [v1.7.0](#v1-7-0-reading-streaks-goals) | 2026-08-26 | Feature release |
| [v1.6.0](#v1-6-0-reading-progress-possession-tracking) | 2026-08-23 | Feature release |
| [v1.5.2](#v1-5-2-maintenance) | 2026-06-22 | Maintenance |
| [v1.5.1](#v1-5-1-maintenance) | 2026-06-22 | Maintenance |
| [v1.5.0](#v1-5-0-password-reset-usability) | 2026-06-22 | Feature release |
| [v1.4.0](#v1-4-0-embeddable-views-arm64) | 2026-06-14 | Feature release |
| [v1.3.1](#v1-3-1-maintenance) | 2026-06-09 | Maintenance |
| [v1.3.0](#v1-3-0-more-languages) | 2026-06-09 | Feature release |
| [v1.2.2](#v1-2-2-maintenance) | 2026-06-08 | Maintenance |
| [v1.2.1](#v1-2-1-import-reliability-multi-user-consistency) | 2026-06-08 | Feature release |
| [v1.2.0](#v1-2-0-startup-screen-update-checks) | 2026-06-01 | Feature release |
| [v1.1.1](#v1-1-1-maintenance) | 2026-06-01 | Maintenance |
| [v1.1.0](#v1-1-0-polish-missing-covers) | 2026-05-31 | Feature release |
| [v1.0.0](#v1-0-0-initial-release) | 2026-05-28 | Initial release |

---

## Unreleased: Series and Volume Fields, Optional Automatic Date Input, Missing Metadata Lookup, Import Duplicate Detection, Data Hygiene & Integrity Fixes

<Badge type="warning" text="In development" />

**Summary:** Adds an optional per-user date input mode for typing a complete date with automatic segment advancement, gathered with the reading date automation options into one **Date Settings** profile card. The current segment-by-segment behavior remains the default. Also adds a **Find missing metadata** action to the book edit drawer, which fills title, subtitle, author list, publisher, publication year, page count, language, description, and cover from an edition the user picks for the book's ISBN, offering only the fields that edition actually changes. In the add-book search the already-imported marker is refined: only an ISBN match hard-blocks a result, while a title-and-author match becomes an advisory **Possibly already imported** warning whose buttons stay enabled, so series volumes with their own ISBN import again. The add-book dialog preselects the possession and medium you picked last, even from a dialog you closed without adding, defaulting to Owned on first use, with that memory kept per browser. The add-book dialog now opens on the **Search & Import** tab instead of the manual entry tab, on every open, and its tab bar now tells a screen reader which tab is selected. The Medium and Possession option lists behind every select, filter, badge, and chart now come from one shared table, and a basket badge for a medium outside the five known formats shows that raw value instead of calling it Print. The rest is data hygiene and data integrity: batch medium updates validated against the five known formats, with a repair for the rows the unvalidated endpoint already poisoned; page count or year batch entries that actually reach the server; missing counts, filters, and badges that now share one definition of missing; a duplicate ISBN from the batch bar that reports a conflict naming the ISBN instead of a database error; the seven enum columns refusing a value the application cannot read back; a restore of a backup that no migration would reach, now running its data repairs; a sign-in avatar that survives a provider whose picture URL redirects; and add-book search candidates that now carry the Open Library subtitle, with the BnF source given 15 seconds of its own so a slow BnF search contributes its results instead of timing out at the shared 10 seconds. A book can now hold a series name and a volume number: the library gains a **Series** sort that groups by that name and orders the volumes ascending inside each group, search gains a `series:` prefix, the book edit drawer holds the two fields in its metadata grid so you can set and clear them yourself, the add-book form offers the same pair so a hand-typed book can carry them from the start, and the Mass Tag Editor writes one series name to every selected book behind a confirmation that says the existing names are replaced. Open Library and Hardcover now fill both fields on an add-book search, an import stores what the chosen result carried and refuses a row whose series name or volume number it cannot store, the book detail view shows either of the two in its metadata grid when the book carries it, and a backup carries both through a restore. BnF and DNB now retry temporary upstream failures, and each failed import source reports whether it was rate limited, unreachable or returned an unexpected response. The card overflow menu for a Want to Read book gained a **Mark as currently reading** action that runs the edit drawer's status switch to that status, date conflict dialog included, and that menu's bubble now sizes to its longest entry above a 208 pixel minimum instead of being pinned to one, so a long German label is no longer drawn outside it.

**Features**
- 📅 **Optional automatic date input advancement.** Enable **Advance to the next segment automatically** in the **Date Settings** card on the profile page to type reading dates and other shared date fields without selecting day, month, and year separately. Completed segments advance automatically, unambiguous single digits are zero-padded, and localized separators remain visible. Deletion, cut, and undo never move focus. Tab, arrow keys, paste, copy, validation, and the calendar picker continue to work in both modes. Existing accounts keep manual segment navigation until they opt in.
- 🗂️ **Merged Date Settings profile card.** The **Date Input Behavior** and **Reading Date Automation** options now share one **Date Settings** card with clearly separated option groups. Each group keeps its own save button and messages, and the card has a single shared entry in the profile section navigation. The two saves are serialized: starting one disables both save buttons until the settings response is stored, so an overlapping save cannot cache a stale copy of the other preference.
- 🔎 **Fill missing metadata for a book you already own.** Open a book, click **Edit**, and use **Find missing metadata** under the **ISBN** field to search the same sources the import search uses for editions of that ISBN. Pick one edition, then tick the fields you want from the ones the panel lists: title, subtitle, author list, publisher, publication year, series, volume number, page count, language, description, and cover. Only fields the edition actually changes are offered: a field the edition does not report, or one whose fetched value already sits in the book (letter case and extra spaces ignored, and the author list compared as a set), is not listed, and an edition with nothing new shows a note instead of an empty field list. Editions that have nothing to offer fold into a collapsed line under the edition list that counts them, so long result lists lead with the editions that matter, and an edition you selected stays listed while you work with it. The two series rows sit between publication year and page count, the order of the edit drawer's own grid, and a volume number counts as a value there even when it is `0`, since a series may start at volume zero: an edition at volume 0 is offered to a book that has no volume yet, and a book already at volume 0 reads as holding a volume rather than as empty. Fields that are still empty are pre-ticked, a field that already has a value only changes when you tick it, and the ticks follow the form: fill a field in yourself while the panel is open and its pre-tick disappears, while a tick you gave yourself survives further edits and only resets when you pick another edition or search again. Applying the author list replaces the whole list, and a source that names the same author twice applies that author once. **Apply selected fields** writes into the form without saving, so you review and press **Save** yourself. A chosen cover is downloaded through the same validated cover import as elsewhere, so the book keeps a local copy; a cover cannot be compared for equality, so it is offered whenever the edition has one. Changing the ISBN drops the results, and nothing is looked up until you ask. **Save**, **Cancel**, **Escape**, and browser back wait while a cover is being imported, and the cover controls stay disabled for that moment, so an apply cannot be cut short. An apply whose edition, ticks, ISBN, or the form values it was about to write changed while its cover was loading is dropped rather than mixing two editions or your own typed text and a fetched value into one save. See [filling in missing metadata](/guide/using-librislog/library#filling-in-missing-metadata).
- 📚 **Sort the library by series, and search a series directly.** The library sort control gains a **Series** option. It groups books by the series text stored on each book and, inside a group, orders them by volume number ascending, so a series reads in volume order and that volume order stays ascending even when you flip the sort to descending. Volume numbers are compared as numbers, not as text, so volume 978 comes after volume 2. A book with no series sorts after every book that has one, in either direction, and a book inside a group with no volume number sorts last in that group. Search gains a `series:` prefix, so `series:earthsea` finds the books carrying that series text while a plain phrase keeps ignoring the field. Both values are held on a book and returned by the API, and the book edit drawer now edits them: **Series** and **Volume** are ordinary cells of the form's metadata grid, beside publisher, publication year, page count, and language, so you can fill, change, or clear both without the API. The add-book form gained the same pair, in the same cells beside publication year, so a book you type in by hand records its series and its place in that series right away instead of needing an edit afterwards, and leaving both empty stores a book with no series and no volume number rather than a zero. The Mass Tag Editor gained the bulk side of the series name: pick **Series** in its action bar, type the name, and it is written to every selected book after a confirmation that names the count and warns that the existing names are replaced and cannot be restored, with the result toast reporting how many books received the name and how many already had it. Surrounding spaces are removed when a series is saved, so one series does not become two by accident. A volume number stays per book, since it describes one book's place in a series, and clearing a series on a whole selection is not offered at all. A volume number is a whole number of zero or higher: `0` is allowed, and a negative one is refused, by the drawer form and by the API, rather than stored or rewritten to zero. See [sorting the library](/guide/using-librislog/library#sort) and [the search syntax reference](/guide/using-librislog/search#field-prefixes).
- 📥 **A series that arrives on its own, and a backup that keeps it.** Where a metadata source reports a series, the add-book search now shows it on the result line beside the publication year, and pressing **Import** stores that series name and volume number on the new book, so a book can enter your library with a place on a shelf you never typed. The same two values arrive from your own file: an import maps a `series`, `Volume`, `Volume number`, or `Tome` column to them, and a row whose series name is longer than the 255 characters the field holds, or that states a series as a list rather than as one name, or that states a volume that is not a whole number of zero or higher, fails its row instead of landing as a guess. The **Simulate** step and the per-row preview report those three refusals before anything is written. A `true` or `false` where a volume number belongs is refused by the API, the import, and the add-book search alike, rather than stored as volume 1 or volume 0. Where one source names several series for one book, which Hardcover's `book_series` does, the first name is kept and the others are discarded, with the discarded names written to the server's debug log. The detail view of a book holds each value you have set as an ordinary cell of its metadata grid, beside language, publisher, publication year, and page count, so a series you set is visible without opening the editor, while a book with neither value shows neither cell instead of two dashes. A backup carries both fields in both formats and a restore gives them back, and a backup taken before this version restores as it always did, with both fields empty on every book until you fill them in. See [importing and exporting](/guide/using-librislog/import-export) and [editing a book](/guide/using-librislog/library#editing-books).
- 🧷 **The add-book dialog remembers your last possession and medium.** The **Possession** and **Medium** selects start from the values you last picked in the dialog, including picks from a dialog you closed without adding anything, and on first use **Possession** preselects **Owned** while **Medium** stays unselected. Every pick updates the memory, and setting **Medium** back to empty is remembered as no medium. The memory is stored in your browser, per browser rather than per account, so accounts sharing one browser share it. See [adding books](/guide/using-librislog/library#adding-books).
- 🔑 **The add-book dialog opens on Search & Import.** The dialog used to come up on the manual entry tab, while finding a book in an external source is the path most users take first. It now opens on the **Search & Import** tab, and it opens there every time, including after you used another tab in an earlier open of the same page. Manual entry keeps its tab and its form unchanged, one click away, and a basket import in which every item fails stays on the **Basket** tab so the failed rows stay visible. See [adding books](/guide/using-librislog/library#adding-books).
- ♿ **The add-book tabs tell a screen reader which one is selected.** The **Manual**, **Search & Import**, and **Basket** tabs now carry the selected state that assistive technology reads, and the selected tab carries the panel association to the panel on screen, so a screen reader announces which tab you are on and names the panel it controls. The tabs' labels, order, appearance, and behaviour are unchanged.
- 📖 **Mark a book as currently reading from the library card menu.** The overflow menu (⋮) on a **Want to Read** book's card or list row gains a second entry, **Mark as currently reading**, alongside **Mark as read**. It runs the same status transition as switching the status to **Currently Reading** in the edit drawer, and it changes no other field but the reading dates: the start date is filled automatically when your reading date settings ask for it, and when the book's existing dates conflict (a start date is already set, or the book was finished before it could start again) the same date conflict dialog opens right there and offers the same keep, use-suggested, and cancel choices as in the drawer, changing nothing until you decide. A **Currently Reading** book's menu keeps its single **Mark as read** entry, and Read or Did Not Finish books still show no menu. Within an open menu, the up and down arrow keys move the focus between the entries.

**Fixes**
- 🔢 **The missing metadata panel survives typed year and page count values.** Opening **Find missing metadata** on a book and choosing an edition used to fail when you had typed a publication year or a page count into the book form first: the panel read the form's number as if it were text, the browser threw, and the edit drawer was replaced by the error page with your in-progress edit lost. The panel now reads that number as a number wherever it compares it, so the lookup works no matter what was typed into those two fields. See [filling in missing metadata](/guide/using-librislog/library#filling-in-missing-metadata).
- 🧹 **Settings cache cleared and guarded across sessions.** Signing out, locally or from another tab, now clears the shared user-settings cache, and a failed OIDC account-link callback clears it too. Every settings request, including direct fetches and saves from the login, single sign-on, layout, and profile screens, carries a request token, so a response that arrives after a logout, repeats a commit, or is older than a newer request can no longer repopulate or overwrite the store. Saving the reading date automation preferences now also refreshes the shared cache, so the book editor picks up the change without a reload.
- 🔒 **Cover import validates redirects hop by hop.** Cover URLs are now checked again at every redirect instead of only at the URL that was submitted, and redirects are followed manually up to three hops. A cover URL on a public host that redirects to a loopback, private, link-local, multicast, or otherwise restricted address, or to a non-HTTP scheme, is refused and nothing is stored, which closes a server side request forgery path in cover imports from the cover picker, the missing covers flow, and the missing metadata lookup. Cover URLs that do not redirect behave exactly as before.
- 🔒 **Book import and data import revalidate every cover redirect.** The two remaining server side cover downloads, the book import endpoint and the CSV, JSON, and XLSX data import, now reuse the same hop by hop checks, so a cover host cannot send the server to a loopback, private, link-local, or cloud metadata address through either of them. In addition, a cover URL from a data import is now checked for a restricted target before the first request, where previously only its URL scheme was looked at. A refused or unfetchable cover only costs that row its cover: the book is still imported and the rest of the import continues.
- 👁️ **A data import reports which covers it skipped.** A cover URL the server refuses or cannot fetch used to leave no trace: the import finished as a success and the covers were simply missing. The completion result now adds a **Covers skipped** list next to the imported and failed counts, with one entry per affected row, the cover value from that row, and one of six reasons (not an HTTP(S) URL, characters the server cannot process, a private or unresolvable address, a refused redirect, a failed download, or a response that was not a usable image). Skipped covers are counted apart from failed rows, so a refused cover still never fails a row or aborts a rollback all import. The list is capped at 50 entries and reports how many further entries it leaves out, so a file with a broken cover on every row cannot make the result unbounded. The **Simulate** step and the per-row preview now also warn, before anything is fetched, about a cover URL that points at a private or unresolvable address, which previously passed with only a scheme check. The refusal reason is a fixed category: an address the server learned from a redirect or a name resolution stays in the server log and is never sent to the browser, which only ever sees the cover value it submitted itself. See [covers in an import](/guide/using-librislog/import-export#cover-images-in-an-import).
- 🔒 **Cover URLs on non-public address ranges are refused.** Cover URL validation now refuses every address that is not globally routable, not just the private, loopback, link-local, reserved, multicast, and unspecified ranges it checked before. This adds the carrier-grade-shared range `100.64.0.0/10` (which holds Tailscale node addresses and, at `100.100.100.200`, the Alibaba Cloud metadata endpoint) and the deprecated IPv6 site-local range `fec0::/10` to the refused set. **Behaviour change for self-hosted users:** covers hosted on a Tailscale or carrier-grade NAT address are now refused instead of downloaded. Ordinary public IPv4 and IPv6 cover hosts are unaffected.
- 📖 **Application logging survives a backup restore.** A restore runs its schema migration inside the running server, and that step used to leave the application's own loggers switched off for the life of the process: afterwards the server kept serving requests while writing no application log lines at all, and only a restart brought logging back. Logging now comes through a restore unchanged, in the application's own format, and application log lines are no longer written twice afterwards.
- 🔒 **The Google Books cover probe no longer follows blind redirects.** The search-result cover size probe, the last cover path that let the HTTP client follow Google Books image links wherever they pointed, now validates every URL from the API response against the same cover import checks before sending a request, follows redirects itself with the same hop-by-hop validation and three-hop budget, and upgrades `http` to `https` with a real scheme comparison so an uppercase `HTTP://` value can no longer slip past the scheme handling. A candidate that fails any of these checks is skipped, so search and import keep returning their results with one less cover choice rather than failing. The probe is also hardened against malformed API payloads: a non-string image link or an unreadable content-length header now costs that one candidate its cover instead of failing the whole book search with an unhandled error.
- 🛡️ **Data hygiene medium updates are validated and repaired.** Setting a book's medium in bulk from the Data Hygiene page used to write any text straight into the database, and one unknown value broke every later read of the library: the list, the book itself, and the Data Hygiene page itself all returned server errors, and nothing inside the app could undo the damage. Unknown mediums are now rejected with a message naming the five valid formats, the batch bar offers medium only as a closed dropdown of those formats, and an automatic migration nulls the medium of any row already poisoned this way, so existing installations recover on their own.
- 🔢 **Page count and year batch updates actually apply.** On the Data Hygiene page, entering a page count or a publication year and clicking **Apply to selected** did nothing at all: the number box's value reached the confirmation code as the wrong JavaScript type, the code threw before opening the dialog, and no request was ever sent. Both fields now open the confirmation dialog and save the value. Emptying a year box still clears the year, entering `0` as a year now stores `0` instead of silently clearing it (leaving the box empty still clears), decimals, exponent notation, and absurdly large integers in either box are refused before they can fail in the database (the browser refuses them with a whole-number message, and the server rejects page counts beyond its integer range), and switching the selected field no longer carries a previously typed value into the new field.
- 🔍 **The data hygiene missing counts, filters, and badges now agree.** A book whose published year was `0`, or whose text field held an empty string rather than nothing at all, carried a badge calling that attribute missing while the chip count ignored the book and that chip's filter could not list it, so the number and the list disagreed. The two readings of missing are now one definition applied to the chip counts, the filters, and the badges alike: a field that is empty or holds nothing but whitespace, and for page count and published year a value of `0` as well. That also counts a value made only of whitespace as missing everywhere rather than nowhere, and a book with a `0` year now appears under the published year chip, so it can finally be corrected from the batch bar. A stored `0` remains a value you can keep.
- 🛡️ **A duplicate ISBN from the batch bar is a conflict, not a server error.** Bulk-setting an ISBN that another of your books already held used to end in a database error and an HTTP `500`. The batch update now answers with the same conflict the Add Book form and an import already give, "This ISBN is already used by another book.", and rolls the batch back, so no book is left half-updated. Any other integrity failure keeps the previous database error handling.
- 🔒 **The seven enum columns refuse values the application cannot read back.** Seven columns store a value from a fixed list: a book's reading status, acquisition status, or medium, a user's role or avatar source, who a shared profile link may be shown to, and the status of a recorded reading session. A value outside that column's known list used to be written to the database untouched, and no database constraint rejected it either, so the row turned into an error page on every later read: that is the hole a single unknown medium from the Data Hygiene page walked through. The model now checks each of those seven columns when a value is assigned to it. A known member or display value (`ebook` as well as `eBook`) is stored as that member, an empty value passes through, which only the medium column may hold, and anything else is refused with a message naming the column and the values it accepts. Stored values, defaults, and the schema are unchanged, so an existing database needs no migration for this. The bulk write behind the Data Hygiene batch bar does not pass through the model, so it is covered in front of the database instead, and that endpoint gained the matching structure: each of its ten fields now has an entry in one table of validation rules, and a field with no rule is refused by name instead of written unchecked.
- 🩹 **A restore repairs a backup that no migration would reach.** A backup whose database file holds tables but no schema version row is stamped at the current version instead of migrated, so the repair that clears unreadable `book.medium` values never ran on exactly those backups, and a restored library could still fail to open a book. The stamping step now runs the automatic data repairs itself and logs how many rows it corrected, so those values are cleared as part of the restore. Valid media are left alone, restoring the same backup a second time changes nothing, and the migration and the restore call one implementation of the repair so the two cannot drift apart.
- 🌐 **Counted labels agree with the number in every language.** Counts that were built in JavaScript, by appending a hard-coded `s`, by writing `(s)` in the translation, or by dropping the noun altogether, said "1 results", "1 Ergebnisse", and "1 Ausgaben ohne neue Inhalte" depending on the language and the number. Those messages are now ICU `plural` messages, so each language picks the form its own plural rules define: German and English distinguish one from several, French additionally carries a `many` branch for large round numbers that uses its ordinary plural, and Chinese keeps its single form. The affected lines are the per source result lines ("Hardcover - 3 Ergebnisse"), the collapsed "nothing new" edition count in the missing metadata panel, the search result count on the library page, the import group badge, the page count unit ("412 Seiten"), the data hygiene footer ("Showing 50 of 51 books", where the noun follows the total rather than the page), and the data hygiene found, selected, confirm and success counts. The page count unit no longer forces the German word to lower case. Every one of these messages is rendered in all five languages by the tests, through the same formatter the components use, and guards reject a message that declines a count in one language but not in another, a message still carrying a hand-rolled plural suffix, and a pair of languages whose identical wording would make them share one compiled plural rule.
- 🖼️ **A sign-in avatar survives a provider whose picture URL redirects.** An OIDC `picture` URL that answered with a redirect, to a CDN or to a second path on the provider's own host, used to end the download and the avatar was silently lost. Redirects are now followed one hop at a time through the same walk the cover paths use, with the same three-hop budget, and no hop is requested before it has passed the URL checks: HTTPS only, no credentials, and the address rules applied to every hop, with the trusted-host allowance meaning the provider's own host on every hop rather than a general private allowance. `AVATAR_FETCH_MAX_BYTES` is now a budget for one whole download instead of a limit per response, so a redirect chain cannot multiply what one avatar fetch pulls. A refused or over-budget download is logged and the sign-in continues unchanged, because an avatar never fails an OIDC login.
- 📚 **Series volumes with their own ISBN are importable again.** In the add-book search, a result was hard-blocked as **Already imported** whenever its title and authors matched any book in your library, even when it carried its own ISBN, so a series volume whose source returns the series name as title was refused after the second tome. The block is now the ISBN match: only an exact-string ISBN match disables the buttons, and the UI also treats a library ISBN and a candidate ISBN as equal when they are the ISBN-10 and ISBN-13 forms of the same number, which is stricter than the server's plain-text duplicate check, while a bare title-and-author match shows an advisory **Possibly already imported** warning with the buttons enabled, following the rule the original duplicate-detection plan specified and the rule the result grouping already used, with the advisory warning following the item into the basket so it is still visible where the import is committed and applying to every edition of a flagged group rather than only the description that matched. See [how the already-imported marker works](/guide/using-librislog/library#how-the-already-imported-marker-works).
- 🔁 **The already-imported check catches up with a library that changed elsewhere.** The add-book search checked your library only when the dialog was opened, so a book you added in another tab, on another device, or through the API while the dialog sat open stayed unmarked there, and its Add button stayed enabled until you closed and reopened the dialog. Each new search now refreshes the check beside the search itself, without delaying results, so the next search in the same open dialog badges that book; the refresh rides on starting a search, so the **Search Google Books too** supplement does not trigger it and a click landing in the brief moment before a refreshed check arrives can still attempt a duplicate, which the server's own conflict still refuses for an ISBN. If that refresh cannot load at all and nothing has loaded since the dialog was opened, a short notice appears under the search bar saying the already-imported check could not be loaded, instead of the results silently reading as a clean library; a later failure after a good load stays silent and simply retries on the next search. See [how the already-imported marker works](/guide/using-librislog/library#how-the-already-imported-marker-works).
- 🌍 **A duplicate ISBN from an import is translated like every other conflict.** When the server still rejected an import because your library already held that ISBN, the error toast showed the raw English sentence from the import pre-check, with the ISBN and an internal row number in it, in every language. Only the data hygiene batch bar translated that conflict before; the Add Book form, the import path, and the book editor's save had checks for this message that could never fire, so their conflicts and the date-validation rejections (a future date, a start after the finish, a finished book without an end date) all passed through in the server's English too. All four places that report a failed import or save now run the error through one shared localiser, so the duplicate conflict reads "This ISBN is already used by another book." in your own language with the ISBN and internal id dropped, and those date rejections are translated there as well. A server validation error the app does not know keeps showing the server's own message when it is a text message; a structured validation detail instead falls back to the site's own generic failure message, which names the action rather than the raw server internals, and unrelated errors keep their previous fallback.
- 🔎 **Open Library candidates now carry their subtitle.** The add-book search and the missing metadata lookup asked Open Library for a fixed list of fields, and `subtitle` was not in it. Open Library only returns what was asked for, so the subtitle of an Open Library edition was never fetched, and the candidate arrived with that field empty even though the source had it. `subtitle` is now part of the request for both the title and the ISBN search, and a candidate that has one brings it along, which saves typing it by hand after the import.
- 🔁 **BnF and DNB retry transient failures, and failed sources say why.** Both sources now retry HTTP 429, 500, 502, 503 and 504 responses with the same exponential backoff as Google Books: a rate limit is retried once, and the other statuses are retried up to three times. A wait the source asks for with Retry-After is obeyed up to 20 seconds, while an absent or unsupported value falls back to the computed backoff. BnF keeps its 15 second request budget and the other source budgets are unchanged. The import search now distinguishes a rate limited source, an unreachable source and an unexpected response instead of showing one generic backend error for all three. A successful response with no matches still shows a zero result count, not an error.
- ⏱️ **BnF has its own 15 second search budget.** Every import source rode the same 10 second client timeout except the Library of Congress, which already carried its own deliberately short 5 seconds. BnF holds the only measured overrun in this repository: a Dublin Core response came back in 10.83 seconds, past the shared 10 second budget, while the other Dublin Core searches in that probe set answered in 1.4 to 6.6 seconds. A BnF search that ran long timed out at 10 seconds, which showed BnF as a failed source in the add-book search while the candidates from the sources that finished were listed normally, so what you lost was the BnF candidates rather than the whole search. BnF now gets 15 seconds of its own, and no other source changed. Nothing in this repository ends an import search sooner: the add-book panel gives up on a search only when you start another one, press cancel, or close the panel, and neither the dev proxy nor the bundled nginx config sets a shorter API timeout. That is this repository only, and not a reverse proxy you run in front of it, where a read timeout under 15 seconds would still cut a slow BnF search short.
- 💾 **A page number is logged once when you dismiss the dialog.** Typing a current page in a book's detail view and then closing it used to write that page into the progress log twice: the field's blur started one save and the close started another, and the server keeps every entry it is handed, so both landed. The dialog now keeps one save running per book, so a second trigger inside that save for the same page is refused, and a page you type while a save is still on its way is sent right after it instead of being dropped once you leave the field, move the slider, or close the dialog, because typing alone queues nothing. Changing it back to the page already on its way drops the superseded queued page instead. Closing the detail view now hands the field to the save machinery on every close except a delete, a close that lands on a book already gone, a close that finds the field still holding an uncommitted page belonging to another book or to a reading session that is no longer the active one, and a close that lands after a session change has invalidated the field's provenance record while its own reload is still on its way, when that page is dropped rather than filed, and otherwise lets it alone decide what is owed, so a page you deliberately type back over the stored one and close on is logged again as the re-log you meant, while a close whose field already holds a stored page still sends nothing. A save that fails no longer leaves the app believing that page was stored: blurring the field again retries it as long as the reading session it was typed under is still the active one, while a save started by closing the dialog is not retried on its own, and reopening the detail view shows the page the log actually holds as long as no save for that book is still on its way at that moment or has failed and left its page in the field for a retry, and a page you typed that no save has yet confirmed is no longer erased out from under you: a reload of the same book (the one a finished quick mark-read of that book, or a library list refresh, triggers while the detail view sits open) leaves the typed page in the field so the blur or close that follows can still send it as its own entry, except that a reload reporting a different reading session as the active one instead paints that session's stored page over the typed one, since a page typed under the session that was replaced must not be filed into its successor. Reloading a book's progress while one of its saves is still on its way keeps the newest page you committed in the field (the page you queued behind the request if one waits, otherwise the page already on its way) instead of the page that reload carried; a page you have typed but not yet committed is what such a reload can still move, and during that window the progress log keeps showing the book's own entries rather than rows left over from another book opened in the meantime. That protection holds within one copy of the detail view that knows about the save: the save state lives with the view itself, and every screen keeps that view mounted, so closing the detail view and reopening it on the same page reuses the same copy with its save state intact, while a copy freshly created by navigating away and back, or by a remount, has no knowledge of an older copy's in-flight request, and its reload can still show the page it fetched. Pressing **Read again** on a book while one of its pages is still being saved does nothing, and while a **Read again** request itself is running the page field and the progress slider are disabled; a save that starts during that request anyway, one begun by closing the dialog, makes the reset step abandon itself for that book instead of landing on top of the save, so starting the book over cannot leave a stray page 0 entry for a later close to log. The **Set to 100%** prompt shown when you mark a book read got the same protection, its button refuses a second tap while its own entry is in flight, a save for one book no longer holds up the prompt of another, and the saving guard belongs to the one prompt that set it rather than to the book: dismissing a prompt while its own entry is in flight releases only that prompt's button, and a dismissed prompt's late answer can no longer re-enable a reopened prompt's button while that newer request is still running. The progress log itself is unchanged: it still appends every entry it receives, and this fix stops the duplicate at the client that sent it.
- 🧾 **No empty slots in a book's detail view.** Opening a book you have not finished describing used to show a **Series** cell, a **Volume** cell and a **Tags** cell each holding a lone dash. Those three now leave the metadata grid entirely when the book carries nothing for them, the way the **Medium** cell already did, so the grid lists only what you filled in. A volume number of `0` is a value and still shows, because zero is a place in a series. This is the detail view and not the edit form: the form keeps every field visible so you can fill it in.
- 📐 **The card menu is as wide as its longest entry.** The overflow menu (⋮) on a library card or list row was pinned to a fixed 208 pixel width, while its entries never wrap, so in German the **Als „Lese ich gerade“ markieren** entry ran past the edge of the bubble and its text was drawn over the book card behind it. The bubble now grows to fit its longest entry, and it keeps 208 pixels as a minimum, so a language with shorter labels gets a menu no narrower than it had. The cap at 80 percent of the viewport width still applies, as does everything else about the menu: its entries, icons, spacing, and actions are unchanged by this fix. Spanish and Chinese menus are exactly as wide as before, while English and French grew by 3 pixels in our tested build, because a label that needs more than the old fixed width now gets it.

**Development**
- 🧯 **Alembic accepts an explicit database, and the test suite pins its own.** `alembic -x url=...` for one invocation or `ALEMBIC_DATABASE_URL` for a shell or CI job now outrank the application's own database URL in the migration environment, so a migration probe can be aimed at a scratch file without editing developer configuration. A plain `alembic upgrade head`, which is what the container entrypoint runs and a backup restore drives in-process, still uses the configured database. Separately, the backend test fixtures now force `DATABASE_URL` to a throwaway file in the system temp directory instead of falling back to the declared default, which is the developer's own library, and a tripwire test fails if a test run's settings ever resolve back to it.
- 🧭 **One table behind the medium and possession option lists.** The five media and the five possession states used to be written out by hand in ten places in the frontend: both selects of the add-book dialog, the import search, the edit drawer, the library and tag editor filters, the data hygiene batch bar, the book detail dialog, the basket, and the ownership and medium charts. They now read one shared table in `frontend/src/lib/constants.ts`, which derives the options from the enum value arrays, so a further enum value appears in every select, filter, badge, and chart at once instead of in ten places that can drift apart. Literal unit tests pin that table's value order, its label keys, and a non-empty label in all five catalogues, and the browser suite and the seed fixtures deliberately keep their own copies of the value lists so a wrong table cannot confirm itself through its own test data. One behaviour change comes with this: a basket badge whose medium is none of the five known formats now shows that raw value instead of silently labelling it Print, which only matters for data the enum validation above already refuses at the door.

**Breaking changes:** None for upgrading. Three automatic migrations run: one adds `usersettings.date_input_auto_advance` with a default of false, and downgrading removes this preference column; the second is a data repair for the data hygiene medium bug. That repair clears `book.medium` only where the stored value is one the application could not read back, which is what the unvalidated endpoint had written there. Every format the application can display keeps its stored value untouched, and downgrading cannot undo the clearing. The third adds two nullable columns to `book`, `series` as `AutoString(length=255)` and `volume_number` as `sa.Integer()`, plus the `ix_book_series` index over `user_id` and `series`. It sets no default and backfills nothing, so every existing row comes back with both columns `NULL` and every book keeps its place in the library with no series until you set one. Downgrading drops `ix_book_series` and then both columns, which is the whole cost: every series name and volume number stored since upgrading is gone. None of the further data hygiene and integrity fixes adds a migration or changes a stored value, and the same medium repair also runs when a backup without a schema version row is restored. The one new variable, `ALEMBIC_DATABASE_URL`, is developer tooling rather than application configuration: nothing in the shipped setup sets it, so an upgrade migrates the configured database exactly as before. Because every alembic run in a process reads it, a backup restore's in-process run included, it must never be set in a deployed server's environment. One narrowing of accepted input is worth knowing before you point an existing client at this release, and it changes no stored data and no response shape: `volume_number` must now be a whole number of zero or higher on book create, on book update, and when confirming a metadata-source candidate, so a body that sent `"volume_number": true`, which used to store volume 1, is answered with a `422` validation error instead. The same floor applies in the Data Import page, and there the effect is a little wider, because a custom file with a `Series` or `Volume` column now has that column mapped and validated where it used to be dropped: a series name over 255 characters or a negative volume fails that row, where the same file used to import it with the column discarded.

---

## v1.14.0: Reviews, Decimal Ratings, OIDC Provisioning & Fixes

<Badge type="tip" text="Feature release" /> <Badge type="info" text="2026-12-21" />

**Summary:** Adds per-book Markdown reviews with spoiler controls and optional public profile sharing, decimal star ratings, a "Not owned anymore" possession state, and a quick Mark as read action on library cards. Single sign-on gains opt-in user provisioning, claim mapping, and group-based roles, plus sign-in visibility in the admin user list and unlink lockout protection. Key fixes close an account-deletion data leak and sign out all browser sessions after a backup restore.

**Features**
- 📝 **Per-book reviews in Markdown.** Add one review per book (headline, Markdown body, quote, spoiler flag) in a dedicated editor inside the book detail view, with an opt-in **Reviews** section on shared profiles (teasers, pagination, and a reader dialog). Supports whole-review spoiler gates and inline `||spoiler||` passages, sanitized with `marked` and `dompurify`.
- ⭐ **Decimal star ratings.** Ratings support 1.0 to 5.0 in 0.1 steps with partial star fill, drag to fine-tune, keyboard stepping, and a `rating:` search prefix. Existing whole-star ratings remain unchanged after the float column migration.
- 📦 **"Not owned anymore" possession state.** Mark sold, gifted, or donated books as no longer owned across forms, imports/exports, `possession:` search, and statistics. The possession filter is now shown on all library tabs, and new books still default to "Owned".
- ✅ **Quick "Mark as read" on library cards.** Want to Read and Currently Reading cards gain an overflow action that marks the book read and logs remaining pages without opening the detail view. Books without a page count are marked read directly, and date conflicts open the detail view instead. The current-page field in the detail view now selects its contents on click or focus, so typing replaces the number.
- 🔑 **OIDC provisioning and group roles.** Opt-in `OIDC_AUTO_CREATE_USERS`, `OIDC_AUTO_LINK_BY_EMAIL`, configurable claim names, and `OIDC_GROUP_ROLE_MAPPING` simplify Authentik and Keycloak setups. All flags default to off with fail-closed validation; see the [configuration guide](/guide/configuration#just-in-time-user-provisioning-and-account-linking).
- 🔐 **Sign-in visibility and unlink guard.** **Administration -> Users** now shows **Password**, **SSO**, or **None** badges per account to check before [disabling password login](/guide/using-librislog/administration#disabling-password-login). Unlinking SSO is blocked in the UI and with HTTP `409` when it would leave the user unable to sign in.

**Bug fixes**
- 🔒 **Complete account deletion.** Deleting a user now removes all owned rows (including API keys, OIDC links, share links, embed tokens, import mappings, and images), rebuilds `user.id` with SQLite `AUTOINCREMENT` so freed IDs are never reused, and sweeps pre-existing orphaned rows on startup.
- 🔒 **Backup restores sign out all browser sessions.** Every browser session is invalidated after a successful restore so nobody stays signed in as a different restored account. API keys continue to work, and failed restores that roll back leave sessions untouched.
- ⭐ **Ratings show on every card over plain HTTP.** Without `crypto.randomUUID`, all star ratings shared one radio group name so only one book kept its filled stars; each rating is now an independent widget.
- ♿ **Unique combobox listbox IDs.** Tag and suggestion inputs now own unique listbox IDs so each field points assistive tech to its own suggestions.

**Dependencies**
- ⬆️ **Refreshed lockfiles.** Updated backend, frontend, and docs dependencies to the latest compatible releases (including FastAPI, Starlette, Uvicorn, SQLAlchemy, SQLModel, Pydantic, Authlib, Playwright, SvelteKit, Vite, Vitest, Tailwind CSS, DaisyUI, and viewerjs). Breaking major upgrades were deferred for a separate pass.

**Breaking changes:** None for upgrading. Three automatic migrations run on startup (float ratings, `book_review`, and `user` `AUTOINCREMENT`), and the new possession value reuses `acquisition_status`. Downgrading drops `book_review` and its reviews, rounds decimal ratings back to whole stars, and cannot read `not_owned_anymore` rows (remap them before downgrading). The one intentional behavior change is that a successful backup restore signs out all browser sessions (API keys keep working).

[Compare with v1.13.0](https://github.com/codebude/librislog/compare/v1.13.0...v1.14.0)

---

## v1.13.0: Catppuccin Themes, Picker and Collapsible Sidebar

<Badge type="tip" text="Feature release" /> <Badge type="info" text="2026-11-05" />

**Summary:** The profile settings gain the four Catppuccin flavors: **Latte** (light), **Frappé**, **Macchiato**, and **Mocha** (dark), and the theme selector becomes a swatch grid with live color previews. The flavors are registered as regular DaisyUI themes from the official Catppuccin daisyUI port, so preview, per-user persistence, chart colors, and the favicon work exactly as they do for the built-in themes. The port's `secondary` color is remapped to Catppuccin's mauve so chart series and secondary buttons stay visible, and Latte gets a contrast-tuned label palette. A new control under the logo also collapses the desktop sidebar to an icon rail and remembers the choice per browser. Existing themes, stored preferences, and the database stay unchanged.

**Features**
- 🧭 **Collapsible sidebar.** A button under the logo shrinks the desktop sidebar from 224 px to an 80 px icon rail with tooltips, so small laptop screens gain content width. The current page stays highlighted in both states, and the choice is stored per browser
- 🌿 **Four Catppuccin flavors.** Latte is the light flavor; Frappé, Macchiato, and Mocha are dark. They are generated at build time by `@catppuccin/daisyui` and registered as ordinary DaisyUI themes, so live preview, per-user persistence, chart colors, and the favicon work exactly as they do for the built-in themes
- 🎨 **Swatch-based theme picker.** Themes are now shown as tiles with a live color preview instead of a dropdown. The four Catppuccin flavors are listed first under a "Catppuccin" heading and the built-in DaisyUI themes follow in their own group. Picking a tile applies the theme immediately
- 🖌️ **Readable secondary color.** The port maps `secondary` to a surface tone, which blends into the page in LibrisLog. It is remapped to Catppuccin's mauve, so chart series, secondary buttons, and the add-book stripe stay visible
- ☀️ **Latte contrast tuning.** The light flavor keeps its palette but picks the higher-contrast label color per accent (light labels on the darker accents, dark labels on the pale ones) and uses blue instead of lavender for primary, so button and badge labels stay legible
- 🖼️ **Correct favicon in every flavor.** The dark favicon now follows the applied theme's own `color-scheme`, so the three dark flavors get it automatically and Latte keeps the light one

**Bug fixes**
- 🔄 **Theme preferences are no longer re-applied on every page load.** The layout compared the stored custom theme against the wrong `localStorage` key, so each load wrote the theme back to storage and repainted the document even when nothing had changed

**Breaking changes:** None. The new themes are additive, there are no API changes, and no database migration is needed (`custom_theme` already stores theme names). Downgrading removes the four themes from the picker; an account that selected one falls back to the default theme until it picks another.

[Compare with v1.12.1](https://github.com/codebude/librislog/compare/v1.12.1...v1.13.0)

---

## v1.12.1: DST Chart & Timezone Fixes

<Badge type="info" text="Maintenance" /> <Badge type="info" text="2026-11-03" />

**Summary:** LibrisLog v1.12.1 fixes a browser freeze in the book detail view when a book's reading progress chart spans a daylight-saving fall-back in the profile time zone. Sub-day time steps now run on the UTC timeline, so tick generation always completes, and day, week, and month steps keep their local wall-clock time, so calendar ticks no longer drift after a transition. It also keeps an explicitly chosen UTC profile timezone instead of replacing it with the detected zone on the next login, and adds a **Use detected timezone** button that switches an account back to automatic detection.

**Bug fixes**
- 🕒 **No more freeze across a DST fall-back.** When the device and profile time zones were the same zone that observes daylight saving, a time step inside the repeated hour could stall or move backwards. Chart.js then kept generating ticks forever, which froze the book detail dialog in Firefox and Chromium-based browsers. Millisecond, second, minute, and hour steps now use the UTC epoch value, so they always move forward. Hour ticks still start on local hour boundaries and show the repeated hour correctly when ticks are hourly, for example 1AM twice.
- 📅 **Calendar ticks stay aligned.** Day, week, month, quarter, and year steps now keep the local wall-clock time instead of adding a fixed number of milliseconds, so day and month ticks no longer land at 23:00 or drift into the wrong month after a DST change.
- 🌍 **Explicit UTC choice is kept.** The timezone picker now offers UTC in every browser, including Chromium-based ones that omit it from `Intl.supportedValuesOf`. The login and OIDC callback used to treat a stored UTC value as "not configured" and replaced it with the detected zone. Saving any timezone now marks it as explicitly chosen, so UTC stays UTC. Existing accounts keep their current behaviour: non-UTC values are untouched, and a legacy UTC default follows the detected zone on login.
- 🔄 **Back to automatic detection.** The timezone card has a **Use detected timezone** button that saves the browser's zone and switches the account back to automatic detection, which follows the browser on each login. Saving a zone still pins it, including UTC.
- 🛡️ **Invalid timezones are rejected.** Saving an empty or unknown timezone name now returns a validation error instead of storing a value that breaks date rendering.
- 🧪 **Regression coverage.** A new test pins the device and profile time zones to `America/New_York` and covers fall-back and spring-forward tick sequences, monotonic time steps, local `startOf` and `endOf` boundaries, non-whole-hour zones, and calendar-unit steps. Login and OIDC callback tests cover unconfigured, explicitly chosen, and version-skew cases, and backend tests cover invalid input and switching back to automatic detection.

**Breaking changes:** None. The new `timezone_configured` flag is added by an automatic database migration. `GET /api/profile/settings` gains one additive field, and `PATCH` accepts an optional `timezone_configured` flag to pin or reset automatic detection. `PATCH` now rejects empty or unknown timezone names with a validation error. Downgrading drops the explicit-choice bit, so a later upgrade treats UTC as unconfigured again.

[Compare with v1.12.0](https://github.com/codebude/librislog/compare/v1.12.0...v1.12.1)

---

## v1.12.0: Mass Tag Editor, Profile Pictures & Authentication Methods

<Badge type="tip" text="Feature release" /> <Badge type="info" text="2026-11-02" />

**Summary:** LibrisLog v1.12.0 adds a Mass Tag Editor page for adding or removing tags on many books at once, profile pictures with three selectable sources (animal avatar, cached OIDC picture, and manual upload with a circular cropper), a separate profile picture toggle for public profiles, and two opt-in authentication options. Administrators can disable password login once single sign-on is in use, and deployments behind an authenticating reverse proxy can sign users in automatically from a forwarded header.

**Features**
- 🏷️ **Mass Tag Editor page.** New page at `/tag-editor`, reachable from Profile → Manage my data, with the same filter bar as the library (search, status, medium, acquisition, tag) plus row selection and "select all matching filters".
  - 🔁 **Add and remove in one step.** Both fields in a single action, applied in chunks of 500 books with progress reporting.
  - ⚠️ **Case-variant warning.** Tags that differ only in capitalization from an existing tag are flagged, with a one-click shortcut to reuse the existing spelling.
  - 🧹 **Orphan tag cleanup.** Tags left on no book are deleted automatically.
- 🖼️ **Profile pictures with three sources.** Choose the generated animal avatar, the picture from your OIDC provider, or an uploaded image. Existing accounts keep the animal avatar, so nothing changes until you pick a source.
  - ✂️ **Built-in cropper.** Uploaded images open in a round cropper before they are sent to the server. The backend validates the image, resizes it to at most 512 pixels, strips metadata, and stores it as WebP under `AVATARS_DIR`.
  - 🏷️ **OIDC pictures refresh on login.** The provider's `picture` claim is cached locally and refreshed on every OIDC login. Linking an account caches the picture without switching the avatar automatically; unlinking removes the cache and falls back to the uploaded picture or the animal avatar.
  - 👁️ **Separate public profile picture toggle.** Share links get their own **Profile picture** section. It is off by default, so existing links keep their current appearance. The tokenized avatar endpoint only serves the image when that section is enabled.
  - 🧹 **Avatar cleanup.** The hourly maintenance task also removes orphaned avatar files that are no longer referenced by a user image row.
- 🔐 **Disable password login.** `PASSWORD_LOGIN_ENABLED=false` hides the email/password form and "Forgot password?" link and makes the login, forgot-password, and reset-password endpoints return `403`. First-admin setup still works, so a new instance can always be bootstrapped. The setup page warns when single sign-on should be linked before logging out.
- 🌐 **Trusted reverse-proxy authentication.** `TRUSTED_PROXY_AUTH_ENABLED=true` signs a user in automatically when a trusted proxy forwards an identity in a configurable header. The header, trusted IPs or CIDR ranges, and an optional shared secret are configurable, and `TRUSTED_PROXY_AUTH_USER_MAP` can translate proxy usernames to account emails when the proxy name is not the email itself. The feature fails closed when misconfigured, rejects ambiguous email matches, and ignores unknown values.
- 🔁 **Automatic OIDC redirect.** `OIDC_AUTO_REDIRECT=true` sends the login page straight to the provider when `PASSWORD_LOGIN_ENABLED=false`. Failed attempts return to the login page with an error instead of looping.
- ⚙️ **Config API.** `GET /api/config` now exposes `password_login_enabled` and the effective `trusted_proxy_auth_enabled` state so the login page can adapt. The profile password field is hidden while password login is disabled.
- 🌍 **Translations.** New login and setup messages in English, German, Spanish, French, and Chinese.

**Improvements**
- 🔍 **Exact tag filters.** `GET /api/books` and the new `GET /api/books/ids` accept `tag` and `exclude_tag` for exact tag name filtering.
- 📋 **Tag listing.** New `GET /api/tags` returns all tags with usage counts.
- 📚 **Authentication documentation.** New configuration reference and administration guidance, including a Traefik BasicAuth example and recovery steps for password lockout.
- ⚙️ **Profile picture settings.** `AVATARS_DIR`, `AVATAR_MAX_UPLOAD_MB`, `AVATAR_MAX_DIMENSION`, `AVATAR_QUALITY`, `AVATAR_FETCH_TIMEOUT_SECONDS`, and `AVATAR_FETCH_MAX_BYTES` control avatar storage, upload limits, image normalisation, and OIDC picture downloads. See the [Configuration guide](/guide/configuration#profile-pictures).

**Dependencies**
- ⬆️ Updated backend and frontend dependencies, including FastAPI, Pydantic, SQLAlchemy, Alembic, Starlette, pytest, Playwright, Scrapling, curl-cffi, SvelteKit, Svelte, Vite, Vitest, and Chart.js. TypeScript 7 was intentionally deferred because it is a major upgrade.
- ➕ Added Pillow for server-side avatar validation and normalisation, and cropperjs for the profile picture cropper.

**Bug fixes**
- 🔐 **OIDC redirect safety net.** A loopback `PUBLIC_APP_URL` such as the old `.env.example` value `http://localhost:5173` is ignored for non-local requests, so existing installations do not redirect users to localhost after upgrading. A startup warning explains how to set it correctly.
- 🔗 **Configurable OIDC callback origin.** `OIDC_CALLBACK_BASE_URL` lets the backend advertise a different public origin for the OIDC callback routes, which fixes login behind proxies that rewrite the `Host` header, such as the Vite dev server on a custom LAN hostname. Left empty, the callback URI is still built from the request as before.

**Breaking changes:** None. The profile picture feature adds an automatic database migration for `user.avatar_source` and the `user_image` table; no manual action is needed. Existing accounts keep the animal avatar, and existing share links keep their current sections because the new **Profile picture** toggle is off by default. Existing endpoints keep their behaviour; only two optional query parameters and new endpoints were added. Both authentication features are disabled by default. Existing installations keep password login and behave exactly as before.

[Compare with v1.11.0](https://github.com/codebude/librislog/compare/v1.11.0...v1.12.0)

---

## v1.11.0: Reading Sessions & Re-reads

<Badge type="tip" text="Feature release" /> <Badge type="info" text="2026-10-24" />

**Summary:** Books can now be read more than once. Each reading is tracked as its own session with independent start and finish dates, and a "Read again" action starts a fresh reading without overwriting earlier dates or progress. A reading history in the book detail dialog lets you add past reads and edit or delete individual sessions, progress restarts per session, and re-read books show a "read ×N" badge. Statistics now distinguish unique books from total completions (with a new "Total reads" card), and the timeline lists one row per completed read, marking re-reads. Data migrates automatically on upgrade.

**Features**
- 📖 **Multiple reading sessions per book.** Each book keeps a list of reading periods (start and finish dates) so re-reads never overwrite earlier dates. A new `reading_session` table stores them; `Book.date_started` / `Book.date_finished` remain a mirror of the current session, so every existing consumer (sorting, timeline, statistics, import/export) keeps working unchanged
- 🔁 **"Read again" action.** A ghost button in the book detail dialog starts a new reading session for a finished book. Earlier sessions and their progress stay untouched, and the progress bar resets to 0 %. This is the recommended way to re-read; changing a book's status from "read" to "currently reading" via the edit drawer is the legacy correction path and can keep the previous finish date
- 📜 **Reading history.** A collapsible block in the book detail dialog lists every session (#, started, finished, status, pages) with per-row edit and delete, plus "Add a past reading" for back-filling handwritten history
- 🏷️ **"read ×N" badge.** Cards, list rows and the book detail dialog show a small badge once a book has been read at least twice
- 📊 **Statistics distinguish unique books from total completions.** A new "Total reads" card shows the number of completed reads (with a "N re-read books" sub-line). `books_finished_per_month/year`, the `books_per_month/year` goals, and `pages_read` now count every completion; "Pages read" in the bucket still counts each book once, so no single-session user sees any change
- 📅 **Timeline lists one row per completed read**, with a "Reread" badge from the second read onward
- 🔄 **Migration is automatic.** Existing books get one session from their dates; reading progress is linked to it. A book with a single session behaves bit-identically to before

**Improvements**
- 🛡️ **Session-aware progress and statistics.** Pages-per-month and pages-per-day no longer discard a re-read's pages as negative deltas (a long-standing bug where a restart at page 0 made every later delta negative)
- 📦 **Export includes a `sessions` dataset.** Re-read history is exported as a flat, book-ID-referenced `sessions` dataset (for auditing and third-party tools). Full re-read history is preserved through [backup and restore](/guide/using-librislog/administration), which copies the whole database
- 🔁 **Full backup/restore upgraded.** Restoring a backup from an older LibrisLog release migrates the schema automatically (the new tables and columns are added on restore)
- 🎯 **Date-conflict dialog gains a "Start a new read" action** for finished books moved back to "Currently reading", keeping the earlier reads in history

**Breaking changes:** None. Existing installs keep working untouched: every book with a single session behaves and scores identically to before, and data migrates automatically on upgrade. Downgrading to a previous release drops re-read history (the `reading_session` table is removed).

[Compare with v1.10.0](https://github.com/codebude/librislog/compare/v1.10.0...v1.11.0)

---

## v1.10.0: More Book Sources & Upgrades

<Badge type="tip" text="Feature release" /> <Badge type="info" text="2026-10-18" />

**Summary:** Adds four more metadata sources to the import search, brings back coverage for non-English editions that Open Library misses, adds an on/off switch for every import source, keeps the Add Book dialog header reachable while scrolling, and updates the frontend framework and dependency set.

**Features**
- 📚 **Bibliothèque nationale de France (BnF)** as a search source, queried over the public SRU endpoint. No API key needed. Strong coverage of French editions: an ISBN such as `9791020923554` returns no result from Open Library but a full record from BnF, with title, subtitle, authors, publisher, year, page count, language, and subject headings. BnF answers one ISBN with several records, including a commercial barcode stub; those are grouped per ISBN so only the richest record is imported
- 🔗 **Inventaire.io** as a search source, queried over its public entities API. No API key needed. It aggregates data from several national libraries and is the only new source that supplies cover images. Inventaire answers ISBN lookups only, because it exposes no title search, so it is reported as skipped on a title search instead of returning an empty result
- 🏛️ **Library of Congress** as a search source, queried over the official SRU server. No API key needed. Coverage is US and English oriented, so it complements rather than replaces the other sources. **This source is only reachable over plain HTTP**, so its queries and responses travel unencrypted; it can be switched off if that is not acceptable in your network. See the [Configuration guide](/guide/configuration)
- 📕 **Deutsche Nationalbibliothek** as a search source, queried over its public SRU endpoint. No API key needed. Strong coverage of German-language editions, and unlike the Library of Congress it answers both title and ISBN searches over HTTPS. Records are read as MARC21, so the subtitle, publisher, year, page count, language, subject headings and description all come through, and co-authors catalogued as added entries are included alongside the lead author. Four cataloguing quirks are handled rather than shown raw: the non-sorting markers the DNB embeds around articles such as the "Der" in *Der Zauberberg* are stripped, a record that flags its own ISBN as misprinted is imported without one instead of with a number that identifies a different book, editors or translators listed as added entries are not reported as authors, and an inverted catalogued name is turned back into reading order without eating the period on a real initial or title. One quirk is passed through unchanged: the DNB transliterates umlauts in its titles, so *Das Maß* comes back as *Das Mass der Erde*
- 🔀 **Every import source can be switched on or off individually.** Seven new `*_IMPORT_SEARCH_ENABLED` settings cover Open Library, BnF, Inventaire.io, the Library of Congress, the Deutsche Nationalbibliothek, Hardcover, and the Google Books fallback. Sources that are switched off are not queried at all
- 🔑 **Hardcover and Google Books are set to `false` in `.env.example`.** Neither can answer a query without credentials, so the example config recommends switching them off unless a token or key is configured. The built-in default stays `true`, so existing installs that never set the variable keep their current behavior after upgrading. A source left on without its credential is reported as skipped and makes no request
- 🚦 **Startup guard for unusable sources.** If no source can answer, the backend refuses to start and names the settings to change, instead of silently returning no search results forever. That includes the case where only Hardcover and Google Books are enabled without their credentials
- 🌍 **Localized source names.** Import sources are shown under their translated name in the search progress list and in the edition chips, in all five UI languages

**Improvements**
- 🌐 **Configurable backend address.** The frontend webserver proxies `/api` to `BACKEND_ADDR` (default `http://backend:8000`) instead of a hardcoded backend host, so the web container can reach a backend outside the bundled `docker-compose.yml`. A value that would break API routing, such as one with a trailing slash, is reported when the container starts. See the [Configuration guide](/guide/configuration)
- 📌 **Sticky Add Book dialog header.** The dialog title and the close button stay pinned to the top of the window while the content scrolls, so closing the dialog no longer requires scrolling back up after a long list of results
- 🔍 **Search results report each source.** The progress list names every source that was queried, including those that were skipped and why

**Dependencies**
- ⬆️ Updated backend and frontend dependencies, most notably SvelteKit 3 and Vitest 5. Building the frontend from source now needs Node.js 22.17 or newer

**Bug fixes / security**
- 🛡️ **Remote SRU responses are parsed with entity expansion disabled.** The BnF, Library of Congress and Deutsche Nationalbibliothek responses are untrusted remote XML and are now parsed defensively, so a hostile or malformed response cannot exhaust memory or read local files through entity references
- 🛡️ **Import rejects cover URLs that point at private addresses.** A book candidate is submitted by the client, so its cover URL is untrusted input. URLs resolving to loopback, private, or link-local addresses are now rejected before download instead of being fetched

**Contributors:** Thank you to **[@mj0nez](http://github.com/mj0nez)** for making the backend address of the webserver configurable.

**Breaking changes:** None. Existing installs keep working untouched: every source defaults to `true`, so no configured source is lost on upgrade. To follow the recommended configuration, set `HARDCOVER_IMPORT_SEARCH_ENABLED=false` and `GOOGLE_BOOKS_IMPORT_SEARCH_ENABLED=false` unless you have configured a token or key. If your deployment blocks outbound plain HTTP on port 210, set `LIBRARY_OF_CONGRESS_IMPORT_SEARCH_ENABLED=false`.

[Compare with v1.9.0](https://github.com/codebude/librislog/compare/v1.9.0...v1.10.0)

---

## v1.9.0: Smarter Import Search & Input UX

<Badge type="tip" text="Feature release" /> <Badge type="info" text="2026-09-15" />

**Summary:** Adds shareable read-only public profile pages with configurable access and content, groups duplicate import-search results into expandable edition groups, lets you collect search results in an import basket and import them all at once, supports multiple parallel import searches, makes running searches cancelable, adds Excel (XLSX) file import, adds a Bookstats import preset, adds configurable reading-date automation, introduces an adaptive date input with a native picker, adds optional book media and medium statistics, supports localized medium and possession searches, detects insecure camera contexts, and fixes timezone handling in the daily page statistics and progress log editing.

**Features**
- 📚 **Edition groups in the import search**: results from different providers that describe the same book (same ISBN, or same title and authors) are now grouped into expandable entries with an "N results" badge. Compare the variants side by side and import the one you want; no result is dropped anymore. The selected edition is highlighted with a border and a "Selected" badge, and every edition row shows a pointer cursor, hover feedback, and a keyboard focus ring. See the [Library guide](/guide/using-librislog/library#how-results-are-grouped) for the exact grouping rules
- 🗂️ **Optional book medium**: classify books as Print, eBook, Audiobook, Comic / Graphic Novel, or Magazine / Newspaper from manual entry, search import, and book editing. Mediums can be filtered in the library, searched with `medium:`, imported/exported, and reviewed in the statistics distribution
- 🌍 **Localized search values**: `medium:` and `possession:` searches accept both their original enum keys and localized display values, such as `medium:Hörbuch` and `possession:Im Besitz`
- 🛑 **Cancelable book search**: while an import search is running, the Search button becomes a Cancel button, so you can stop the request and refine your query
- ⌨️ **Escape closes dialogs and drawers**: overlays such as the sidebar, the book drawer, and the import modal can now be closed with the Escape key
- 📅 **Adaptive date input**: date fields in the book form now use a segmented year/month/day input that no longer assumes the month or day after the first keystroke, validates values as you type, and accepts pasting a complete date. A calendar button next to the field opens the native date picker
- 🌐 **Searchable timezone picker**: the timezone setting on the profile page is now a searchable dropdown covering all IANA timezones
- 📷 **Secure context detection in the barcode scanner**: if LibrisLog is served outside a secure context (plain HTTP on a remote host), the scan button is hidden and the scanner explains why the camera cannot start, instead of showing a black box. See the [Library guide](/guide/using-librislog/library#isbn-barcode-scan) for details
- 🎥 **Active camera name in the scanner**: the barcode scanner now shows the name of the active camera in a badge next to the switch button, so you always know which lens is being used
- 🔗 **Heimdall dashboard integration**: new documentation for the LibrisLog enhanced app, which shows your reading statistics directly on [Heimdall](https://github.com/linuxserver/Heimdall) tiles
- 🔗 **Shareable public profile pages**: create named, read-only profile URLs from the Profile page. Configure each link independently for public or logged-in-only access, selected profile sections and statistics, language, and an optional expiration date. Shared pages include responsive book cards, a mobile-safe reading timeline with incremental loading and hidden-book hints, full-library search with incremental loading, selectable 12-month/3-year/all-time trend ranges with value tooltips, distribution and rating panels, and the owner's generated avatar. Existing links can be copied, opened, edited, or revoked. The full URL token is only revealed on demand and is shown once after creation. See the [Profile guide](/guide/using-librislog/profile#url-profile-sharing) for setup and security details
- 🧺 **Import basket**: search results now offer an **Add to Basket** action next to the existing **Add** button. Collected books appear in a new **Basket** tab with a live count badge, where you can review them, remove individual entries, and import everything in one go. Each entry remembers the reading status, possession status, and medium that were selected when it was added. If some books fail during a basket import, the successful ones are imported and the failed ones stay in the basket so you can retry or remove them. The same book cannot be added twice
- 🔎 **Parallel import searches**: open multiple independent search panels in the Add Book dialog and run different queries concurrently. Each panel keeps its own results and can add selected books to the shared import basket
- 📅 **Configurable reading-date automation**: choose independently whether moving a book to Currently Reading, Read, or Did Not Finish should fill a missing start or finish date automatically. Existing dates are preserved, and disabling automation allows intentionally unknown dates without additional transition popups. See the [Profile guide](/guide/using-librislog/profile#reading-date-automation)
- 📥 **Excel (XLSX) data import**: the Data Import page now accepts `.xlsx` and `.xlsm` workbooks alongside CSV and JSON. LibrisLog reads the workbook's active worksheet, treats the first non-empty row as the header and every following row as a record, shows the parsed sheet name next to the row and field counts, and runs the result through the same mapping, preview, validation, and import flow as CSV. Dates are read as ISO strings, whole numbers stay integers, and empty rows are skipped. See the [Import & Export guide](/guide/using-librislog/import-export#supported-formats)
- 📥 **Bookstats import preset**: a new built-in, read-only mapping for the German Bookstats export. It translates German reading, acquisition, and medium values, converts Excel serial dates, reorders "Last, First" author names, maps the rating (with `0` as unrated), and merges `Genre` and `Kategorie` into tags. Load it from the saved-mappings dropdown like the Goodreads Export preset. See the [Import & Export guide](/guide/using-librislog/import-export#predefined-mappings)

**Bug fixes**
- 🗓️ **Timezone-correct daily page statistics**: pages read between two progress updates are now attributed to calendar days in the user's timezone instead of fixed 24h slots, so the pages-per-day view matches your local days. Your heatmap may shift slightly after the upgrade
- 🕐 **Timezone-aware progress date editing**: editing a progress entry's date in the book detail view now interprets the value in your profile timezone instead of the browser's, so entries stay on the correct calendar day and streaks remain accurate
- 🏷️ **Better contrast for selected suggestion items**: the selected entry in tag and author suggestion dropdowns now has stronger contrast and a visible border in all themes
- ⚠️ **Undated read imports remain usable**: import previews show a non-blocking warning when a book is marked Read without a finish date, instead of treating the intentionally missing date as an import error

**Breaking changes:** None.

[Compare with v1.8.0](https://github.com/codebude/librislog/compare/v1.8.0...v1.9.0)

---

## v1.8.0: Camera & Zoom Control, Optional Telemetry

<Badge type="tip" text="Feature release" /> <Badge type="info" text="2026-09-02" />

**Summary:** Adds camera selection and zoom control to the barcode scanner, optional anonymous installation telemetry with a publicly verifiable census, a new Homer dashboard integration, and several usability and dependency fixes.

**Features**
- 📷 **Barcode scanner camera & zoom** — switch between your available cameras and zoom in on the code directly in the scan view. Your camera and zoom level are remembered for the next scan
- 📡 **Optional anonymous telemetry** — a privacy-focused installation census (version, OS, architecture, runtime) sent on startup and then every 24 hours. It is enabled by default and can be disabled with `TELEMETRY_DISABLED=true`. The telemetry server is open source and the aggregated results are public at [metrics.librislog.app](https://metrics.librislog.app/). See the [Telemetry guide](/guide/telemetry) for details
- 🖼️ **Homer dashboard integration** — new documentation for showing your reading statistics on a [Homer](https://github.com/bastienwirtz/homer) dashboard using its LibrisLog smart card
- 🔢 **Current-page input clamping** — the page input in the book details now clamps to the book's page count while you type, so an out-of-range value can no longer be entered
- 🔒 **Dependency updates** — upgraded backend and frontend dependencies, including fixes for security advisories in Starlette and joserfc
- 🛠️ **Developer CLI fix** — adjusted the `llc` CLI for the updated Typer exception handling

**Bug fixes**
- 🏷️ Fixed the reading-status badge overflowing its border in the book details view for books with many authors — the author list now wraps and the badge stays on a single line

**Breaking changes:** None.

[Compare with v1.7.0](https://github.com/codebude/librislog/compare/v1.7.0...v1.8.0)

---

## v1.7.0: Reading Streaks & Goals

<Badge type="tip" text="Feature release" /> <Badge type="info" text="2026-08-26" />

**Summary:** Adds a gamification section to the dashboard with reading streaks and reading goals, a richer book model with multiple authors, a new field-specific search syntax, and a more flexible file import.

**Features**
- 👥 **Multiple authors per book** — a book can have any number of authors (normalized per-user author model). The legacy API `author` field is deprecated in favor of the `authors` list
- 🏆 **Reading streaks & goals** — a gamification section on the dashboard shows your current and all-time longest reading streak (with date range) plus playful progress cards for reading goals. Goals (pages/day, pages/month, books/month, books/year) are configured on the profile page and disabled by default; the whole section can be switched off
- 🎲 **Random "Next to Read" suggestions** — the dashboard's suggestion shelf now picks a random selection from your want-to-read list on every visit
- 🔍 **Enhanced search** — field-specific prefixes (`author:`, `title:`, `publisher:`, `tag:`, `language:`, `possession:`, `notes:`, `description:`), quoted phrases, and `-` negation
- 📚 **"All books" library tab** — browse every book regardless of reading status, with the usual search and sort controls
- 📈 **Author statistics card** — total book count and distinct author count on the statistics page
- 📥 **Improved file import**
  - New `authors` target field (accepts a plain string or an array; legacy `author` mappings keep working)
  - **CSV delimiter** is now user-configurable (default `,`)
  - **`date_added`** can be imported — preserves original library dates when migrating from other tools
  - Transforms may return **lists** for the `authors`/`tags` targets (e.g. `value.split(';')`)
  - Preview renders `authors` and `tags` as JSON arrays
- 📤 **Data export** — `authors` and `tags` export as lists in JSON, round-tripping through the adaptive import
- 🏷️ **Possession naming** — the acquisition/possession field and its search prefix are now consistently called **possession**

**Bug fixes**
- 📊 Fixed the inverted Top Rated / Worst Rated ordering on the statistics page

**Breaking changes**
- ⚠️ Creating a book now requires **at least one author** (via `authors` or the legacy `author` field) — API requests without any author are rejected
- ⚠️ The `availability:` search prefix is renamed to `possession:`

[Compare with v1.6.0](https://github.com/codebude/librislog/compare/v1.6.0...v1.7.0)

---

## v1.6.0: Reading Progress & Possession Tracking

<Badge type="tip" text="Feature release" /> <Badge type="info" text="2026-08-23" />

**Summary:** Improved reading-progress tracking with automatic cross-view synchronization, a new possession model for tracking what you own, and a wave of UI, statistics, and reliability improvements.

**Features**
- 📖 Automatic synchronization of reading progress across book cards and the detail view
- 📚 Possession tracking — mark books as owned, borrowed, digitally available, or to acquire
- 📊 Possession information added to the statistics page
- 🏷️ Visual "needs to be acquired" indicators on book cards
- 📝 Improved reading-status transitions, including a start-date prompt and smarter progress-completion handling
- 📅 Timezone-aware progress charts with better visualization
- 🎨 Refined sort selector and other UI improvements
- 🔒 Updated dependencies and applied frontend security patches

**Breaking changes:** None.

[Compare with v1.5.2](https://github.com/codebude/librislog/compare/v1.5.2...v1.6.0)

---

## v1.5.2: Maintenance

<Badge type="info" text="Maintenance" /> <Badge type="info" text="2026-06-22" />

**Summary:** Small maintenance release improving the accuracy of reading-progress visualizations.

**Bug fixes**
- 📊 Fixed the fallback logic for the start date used in the reading-progress chart in the book detail view
- 🐛 Improved reliability of progress timeline calculations

**Breaking changes:** None.

[Compare with v1.5.1](https://github.com/codebude/librislog/compare/v1.5.1...v1.5.2)

---

## v1.5.1: Maintenance

<Badge type="info" text="Maintenance" /> <Badge type="info" text="2026-06-22" />

**Summary:** Small maintenance release fixing an issue in the book edit drawer.

**Bug fixes**
- 🐛 Fixed an issue where the edit drawer could fail to open correctly in certain situations

**Breaking changes:** None.

[Compare with v1.5.0](https://github.com/codebude/librislog/compare/v1.5.0...v1.5.1)

---

## v1.5.0: Password Reset & Usability

<Badge type="tip" text="Feature release" /> <Badge type="info" text="2026-06-22" />

**Summary:** Adds password-reset functionality with email support, improves cover imports, and brings several usability and statistics enhancements.

**Features**
- 🔐 Password reset via email
- 🖼️ Cover imports now follow HTTP redirects automatically
- 📱 Android back-button support for navigation drawers
- 💡 Author and publisher suggestions on the Data Hygiene page
- 📊 Reading-progress charts scaled by actual elapsed time

**Bug fixes**
- 🐛 Various UI and usability fixes

**Breaking changes:** None.

[Compare with v1.4.0](https://github.com/codebude/librislog/compare/v1.4.0...v1.5.0)

---

## v1.4.0: Embeddable Views & ARM64

<Badge type="tip" text="Feature release" /> <Badge type="info" text="2026-06-14" />

**Summary:** Introduces embeddable library views, ARM64 Docker support, improved data-hygiene workflows, and auto-generated database documentation.

**Features**
- 🖼️ New HTML iframe **embed endpoint** for dashboards, homepages, and other applications
- 🏗️ **ARM64 Docker images** for Raspberry Pi and other ARM-based systems
- 🧹 Improved Data Hygiene UX for incomplete or inconsistent metadata
- 📊 Integration documentation for Dashy and Glance
- 🗄️ Auto-generated database schema documentation
- 🧪 Frontend test and type improvements

**Contributors:** Thank you to **@Jossey28** for adding ARM64 Docker build support.

**Breaking changes:** None.

[Compare with v1.3.1](https://github.com/codebude/librislog/compare/v1.3.1...v1.4.0)

---

## v1.3.1: Maintenance

<Badge type="info" text="Maintenance" /> <Badge type="info" text="2026-06-09" />

**Summary:** Small maintenance release improving the reliability of update notifications.

**Bug fixes**
- 🔔 Fixed a caching issue affecting the version update indicator

**Breaking changes:** None.

[Compare with v1.3.0](https://github.com/codebude/librislog/compare/v1.3.0...v1.3.1)

---

## v1.3.0: More Languages

<Badge type="tip" text="Feature release" /> <Badge type="info" text="2026-06-09" />

**Summary:** Expands localization support, refines statistics calculations, and improves documentation.

**Features**
- 🌍 Added **Spanish, French, and Chinese (Simplified)** UI languages with expanded localization coverage
- 📈 Improved pages-per-day statistics calculations
- 📖 Integration documentation (Dashy, Home Assistant) and general documentation improvements

**Breaking changes:** None.

[Compare with v1.2.2](https://github.com/codebude/librislog/compare/v1.2.2...v1.3.0)

---

## v1.2.2: Maintenance

<Badge type="info" text="Maintenance" /> <Badge type="info" text="2026-06-08" />

**Summary:** Small maintenance release focused on Goodreads import data handling.

**Bug fixes**
- 🐛 Fixed the Goodreads notes transformation during import processing

**Breaking changes:** None.

[Compare with v1.2.1](https://github.com/codebude/librislog/compare/v1.2.1...v1.2.2)

---

## v1.2.1: Import Reliability & Multi-User Consistency

<Badge type="tip" text="Feature release" /> <Badge type="info" text="2026-06-08" />

**Summary:** Focused on import reliability, multi-user data consistency, and quality-of-life improvements.

**Features**
- 📥 Improved Goodreads import mapping templates and book import handling
- 👥 **Per-user ISBN uniqueness** — the same ISBN can now exist for different users without conflict
- 🌐 Support for a custom documentation domain

**Bug fixes**
- 🐛 Fixed issues affecting Goodreads imports

**Contributors:** Thank you to **@badcrc** for their first contribution.

**Breaking changes:** None. (The ISBN uniqueness change is a database migration and runs automatically on upgrade.)

[Compare with v1.2.0](https://github.com/codebude/librislog/compare/v1.2.0...v1.2.1)

---

## v1.2.0: Startup Screen & Update Checks

<Badge type="tip" text="Feature release" /> <Badge type="info" text="2026-06-01" />

**Summary:** Improves the initial user experience and adds automatic update awareness.

**Features**
- 🚀 New startup loading screen for a smoother launch
- 🔔 **Release update check** that notifies you when a new version is available

**Breaking changes:** None.

[Compare with v1.1.1](https://github.com/codebude/librislog/compare/v1.1.1...v1.2.0)

---

## v1.1.1: Maintenance

<Badge type="info" text="Maintenance" /> <Badge type="info" text="2026-06-01" />

**Summary:** Maintenance release focused on thumbnails, bug fixes, and stability.

**Bug fixes**
- 🖼️ Improved thumbnail generation and image quality
- 🐛 Fixed several cover and thumbnail handling issues
- 🧪 Test-suite maintenance and documentation build workflow improvements

**Breaking changes:** None.

[Compare with v1.1.0](https://github.com/codebude/librislog/compare/v1.1.0...v1.1.1)

---

## v1.1.0: Polish & Missing Covers

<Badge type="tip" text="Feature release" /> <Badge type="info" text="2026-05-31" />

**Summary:** A refinement release focused on usability, workflow completeness, and overall polish.

**Features**
- 📚 Improved missing-book-cover workflow for incomplete metadata
- 🌐 Refined translations and i18n coverage
- 🧩 UX and UI improvements across the application
- 📖 Documentation updates

**Breaking changes:** None.

[Compare with v1.0.0](https://github.com/codebude/librislog/compare/v1.0.0...v1.1.0)

---

## v1.0.0: Initial Release

<Badge type="tip" text="Initial release" /> <Badge type="info" text="2026-05-28" />

**Summary:** The first stable release of LibrisLog — a self-hosted, multi-user book tracking web app with full data ownership.

**Features**
- 📚 Library management with four reading states (Want to Read, Reading, Read, Did Not Finish)
- 📖 Reading-progress tracking with per-book history
- 📊 Statistics dashboard (heatmaps, charts, reading trends)
- 📷 ISBN barcode scanning (browser-based, mobile-friendly)
- 📥 Imports from Goodreads, Open Library, Google Books, and custom CSV/JSON
- 🖼️ Automatic cover-art fetching with manual fallback
- 👥 Multi-user support with roles and optional OIDC login
- 🔌 REST API with OpenAPI documentation
- 🐳 Self-hosted via Docker Compose (SQLite, lightweight setup)
- 🎨 Light/dark themes and responsive UI

[Full changelog](https://github.com/codebude/librislog/commits/v1.0.0)
