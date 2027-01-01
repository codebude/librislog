# Library

The library is the heart of LibrisLog. It organizes your books into four reading statuses and provides tools for managing your collection.

## Reading Statuses

Books are categorized into four statuses:

| Status | Description |
|--------|-------------|
| **Want to Read** | Books you plan to read |
| **Currently Reading** | Books you're actively reading |
| **Read** | Books you've finished |
| **Did Not Finish** | Books you started but abandoned |

Each status has its own tab in the library view, making it easy to browse your collection by reading state. A fifth **All Books** tab shows every book regardless of status; like the other tabs it supports search and sorting (smart sort is disabled there, since it's based on per-status defaults).

Books that are **Want to Read** or **Currently Reading** also have a small overflow menu (⋮) on their card in the library. Choosing **Mark as read** there sets the reading status to Read and, when the page count is known and progress is incomplete, logs the final page as progress in one step. Books without a page count are simply marked as read and their progress is left unchanged. If the book already has a finish date that conflicts, nothing is changed by the quick action: when no other book is open, its detail view opens so you can resolve it there, and when another book's detail or edit view is already open, that view stays untouched and a persistent message offers a Details action to switch to the conflicted book. A **Want to Read** book's menu offers a second entry, **Mark as currently reading**: it runs the same status transition as switching to **Currently Reading** in the edit drawer and changes no other field but the reading dates, the start date is filled automatically when your reading date settings ask for it, and when the book's existing dates conflict the same date conflict dialog opens right there and offers the same keep, use-suggested, and cancel choices as in the drawer, changing nothing until you decide. Books that are already Read or Did Not Finish do not offer the actions. Once the menu is open, the up and down arrow keys move the focus between its entries.

## Possession

Possession is separate from reading status. Choose whether a book is owned, borrowed, available digitally, still needs to be acquired, or not owned anymore (for example, you read it and later sold, gifted, or donated it). In the Want to Read view, books that still need to be acquired show a shopping-cart indicator. Use the possession filter, available on every tab, to narrow the list without changing its newest-first order.

Each book can also have an optional medium: Print, eBook, Audiobook, Comic / Graphic Novel, or Magazine / Newspaper. Use the medium filter to narrow the library, or search with `medium:audiobook`. A missing medium is valid when it is not known yet.

![Library](/screenshots/library-read.png)

## Navigation

- Switch between tabs using the bottom navigation bar on mobile or the sidebar on desktop
- Use the button under the logo to collapse the desktop sidebar to an icon-only rail; the choice is remembered in your browser
- The current page is highlighted in the sidebar and the mobile tab bar
- Books are displayed as cards with cover images, titles, and authors
- Click any book to open the detail view

## Book Cards

Each book card shows:
- Cover image (or placeholder if no cover)
- Title and author
- Current reading progress (for "Currently Reading" books)
- Star rating with partial fill for fractional values (for "Read" books)

## Detail View

Clicking a book opens the detail dialog/drawer showing:
- Full cover image
- Complete metadata (title, subtitle, author, ISBN, publisher, year, pages, and language, plus the medium, the series name and its volume where the book has them)
- Reading status badge
- Star rating (clickable and draggable to change, in 0.1 steps from 1.0 to 5.0; arrow keys fine-tune by 0.1, Shift+arrow by 0.5)
- Reading progress slider (for books with page count)
- Tags (only where the book has any)
- Notes
- Review (your own write-up, see [Review](#review))
- Blurb/description with expand/collapse
- Action buttons: Edit, Delete

## Adding Books

### Manual Entry

Use the "Add Book" button and pick the **Manual** tab to enter book details by hand; the dialog itself opens on the **Search & Import** tab. Fill in title, author, and optional fields like ISBN, publisher, page count, and medium. The medium can be left unset.

The **Possession** and **Medium** selects come preselected with the values you last picked in the add-book dialog, including picks from a dialog you closed without adding anything, and on first use **Possession** starts at **Owned** while **Medium** stays empty. The preference is kept in the browser, per browser rather than per account, so in this multi-user app accounts that share a browser share it. Choosing a value for one book updates what the next dialog starts with, and setting **Medium** back to empty is remembered as no medium.

A book can have **multiple authors**: type a name and press **Enter** to add it as a chip. Authors are shown joined with "; " throughout the app, so names written last-name-first (e.g. `"Doe, Jane"`) stay unambiguous.

### Import Search

Search external sources for book metadata:
- **Open Library** — Free, no API key required
- **BnF** (Bibliothèque nationale de France) — Free, no API key required; strong French-language coverage
- **Inventaire.io** — Free, no API key required; ISBN searches only, and the only new source that provides cover images
- **Library of Congress** — Free, no API key required; US/English coverage. Uses unencrypted HTTP, see [Configuration](/guide/configuration)
- **Deutsche Nationalbibliothek** (German National Library) — Free, no API key required; strong German-language coverage. Note that the DNB transliterates umlauts in its catalogued titles, so searching for *Das Maß* returns a record titled *Das Mass der Erde*. An ISBN lookup returns the title the DNB holds for that ISBN, transliterated or not
- **Hardcover.app** — Requires API token, off in `.env.example` by default
- **Google Books** — Requires API key, off in `.env.example` by default, fallback only

All enabled sources are queried **in parallel** for both title and ISBN searches. Inventaire is the exception: it has no title-search route, so on a title search it is reported as skipped. Google Books is only used as a **fallback** when the other sources return no results, or on demand via the **Search Google Books too** button, which adds Google Books results to the current results.

A result line shows the source, the publication year, and, when the source reports one, the series name with its volume. **Open Library** and **Hardcover** are the only sources that report a series, and Open Library carries one for a minority of the docs it returns (its French coverage is the weakest), so a result without a series line says nothing about the book itself. Importing a result that does carry one stores the series and the volume on the new book. [Editing books](#editing-books) covers typing the two values yourself, and the Mass Tag Editor's **Series** action sets one name across a selection.

Each source can be switched off individually. Hardcover and Google Books are set to `false` in `.env.example`, because neither can answer without credentials: add the key or token and set the matching `*_IMPORT_SEARCH_ENABLED` to `true`. A source that is on but has no credential is listed as skipped and is never contacted. See [Configuration](/guide/configuration) for the settings and for the rule that at least one source must stay usable.

While a search is running, the **Search** button changes to **Cancel**, so you can stop the request at any time and refine your query.

The search dialog also supports multiple parallel searches. Click **New parallel search** to open another independent search panel. Each panel keeps its own results while selected books can be added to the shared basket. Choose the possession and medium once above the panels; those values apply to books added from any search.

#### How results are grouped

Different providers often describe the same book slightly differently (title language, page count, publisher, cover). Instead of dropping these variants, LibrisLog keeps every result and groups the ones that represent the same book. Each group shows a **"N results"** badge with a **Show editions** toggle: expand it to review the individual records and pick the one you want to import.

Results are grouped by this rule:

- **Same ISBN**: if two results carry the same ISBN, they are grouped together. ISBN-10 and ISBN-13 forms of the same ISBN count as equal (e.g. `0441013597` and `9780441013593`).
- **No ISBN, same title + same authors**: results without an ISBN are grouped by a normalized title (case- and whitespace-insensitive) together with the same sorted author names.

Consequences you may notice:

- Two results with the *same title* but **different ISBNs** are **not** grouped: they are different editions (different language, publisher, or page count) and appear as separate entries.
- A result with an ISBN and a result without one are never grouped, even if the title and authors match.
- Results that differ only in metadata (cover, publisher, page count, description) but share an ISBN or title+author are grouped so you can compare them side by side.

Because an ISBN can only be owned once per user, a group with a shared ISBN always represents a single book, so importing one variant is enough.

### How the already-imported marker works

Search results are also checked against your own library, and the marker follows the same ISBN-first rule as the grouping:

- **Same ISBN**: if a result's ISBN (ISBN-10 and ISBN-13 forms count as equal) matches a book in your library, it is badged **"Already imported"** and its Add and Add to Basket buttons are disabled. This is the one case the app treats as a settled duplicate: an account is meant to hold an ISBN only once, and the marker compares ISBN-10 and ISBN-13 forms as equal, so it flags cross-form pairs even a plain-text duplicate check would let through.
- **Same title + same authors, different or missing ISBN**: the result is badged **"Possibly already imported"** as an advisory warning, and both buttons stay enabled. This is what lets series volumes that share a series title and author, each with its own ISBN, be imported one by one. The advisory warning travels with the book into the basket, so it is still on the row where you press Import Basket.

Two results with different ISBNs are treated as different books: they are grouped separately, marked separately, and can each be imported and sit in the basket next to the other. The check is made per grouped book, so when one of a group's editions matches your library, every edition in that group carries the same marker. Title-and-author matching is exact (title and author names trimmed and lowercased, both title and at least one author required), with no fuzzy matching: under this rule the same title by a different author is not flagged, though a result whose ISBN matches a library book is badged regardless of author.

The check is refreshed whenever you start a new search, so a book you added on another device is picked up in an open dialog without closing it. If the check could not be loaded at all, a warning line appears above the results instead of the list silently looking clean.

### ISBN Barcode Scan

Use the camera to scan ISBN barcodes. The app uses the device's camera with real-time barcode detection to quickly look up books.

::: warning Requires a secure context

Camera access is only available when LibrisLog is served in a **secure context**. A page is a secure context when it is served over **HTTPS** or from `http://localhost` (or `http://127.0.0.1`). Accessing the app via a plain `http://` address on a remote host — e.g. `http://192.168.1.10:8001` — is **not** a secure context, and the camera will not start. See [MDN: Secure contexts](https://developer.mozilla.org/en-US/docs/Web/Security/Dangerous_Contexts) for details.

If the barcode scan button is hidden or the scanner shows a black box, your browser is likely blocking camera access because the app is not running in a secure context. Serve LibrisLog behind HTTPS (a reverse proxy with a TLS certificate) or access it via `localhost` to enable scanning.

:::

## Editing Books

Click the "Edit" button in the detail view to modify any book property. Changes are saved immediately.

The **Series** and **Volume** fields sit in the edit drawer beside publisher, publication year,
page count, and language. Type the series name as you want it grouped and sorted, and the volume
number as a whole number of zero or higher. A volume number can be `0`, but a negative one is
refused: the form will not save it and the API rejects the request, so a negative is never stored
and never rewritten to zero. Series names are compared as plain text, so keep the spelling
consistent across the volumes of one series. The series name takes at most 255 characters, the
same limit the server enforces. Clearing either field and saving removes the stored value.

### Filling In Missing Metadata

Imported books sometimes arrive without a publisher, a publication year, a page count, a
language, or a cover, and sometimes even a stored title, subtitle, author list, or description
could be improved. Open the book, click **Edit**, and use **Find missing metadata** under the
**ISBN** field.

1. The search runs against the ISBN currently in the field, using the same sources as the
   [import search](#import-search). Nothing is looked up until you press the button, and a search
   that takes too long can be cancelled.
2. Pick one of the returned editions. Each one shows its source, year, page count, publisher, and
   language, so the printings are easy to tell apart. Editions that have nothing this book does not
   already hold are folded into a collapsed line below the list that names how many they are, so
   the useful ones are not buried; open the line to reach them anyway, for example to take a look
   at a cover. When no returned edition has anything to offer, the panel says so plainly instead of
   showing an empty list. The edition you are working with never moves out from under you while it
   is selected, even after you apply its fields.
3. Tick the fields you want from the ones the panel lists: title, subtitle, author list,
   publisher, publication year, series, volume number, page count, language, and description. A
   field appears only when the chosen edition reports a value for it and that value differs from
   what the book already holds. A field that is still empty on the book is pre-ticked. A field
   that already holds a value is not, and only changes when you tick it yourself. The ticks
   follow the form: fill a field in by hand while the panel is open and its pre-tick goes
   away, and a tick you gave
   yourself survives further edits until you pick another edition or search again. Text values are
   compared ignoring letter case and extra spaces, and the author list is compared as a set, so the
   same authors in another order are not offered as a change. Applying an author list also drops
   duplicates: the same name twice in a source becomes one author. When the edition has nothing new
   to offer, the panel says so instead of listing empty checkboxes.
4. Press **Apply selected fields**. The values land in the form only, nothing is stored yet.
   Applying the author list replaces the whole list. Check the values, adjust anything by hand,
   then press **Save**.

The cover follows its own rule with one extra step. A cover image cannot be compared for
equality, so the cover is offered whenever the chosen edition has one, and it is unticked when
the book already has a cover. Applying it downloads the candidate image through the same
validated cover import used elsewhere, so the book keeps a local copy instead of a link to an
external server, and it is still not saved until you press **Save**.

A cover can take a moment to arrive. While it does, **Save**, **Cancel**, **Escape**, and the
browser back button all wait, and the cover controls stay disabled, so the book cannot be stored
in the state it had before you pressed **Apply** and the import cannot be cut short. If you pick
another edition, change a tick, or type into one of the fields the apply was about to write while
the cover is still loading, that apply is dropped and the panel says the selection changed, so
nothing from the edition you moved away from ever overwrites what you typed.

Two limits are deliberate. LibrisLog stores the publication year rather than a full publication
date, so a candidate offers its year and nothing more. The lookup is per book and runs only when
you ask for it: there is no automatic lookup on save and no bulk metadata editor. Changing the
ISBN while the panel is open drops the results, since they belong to the previous ISBN.

## Review

Every book can hold one review: a longer write-up of your own, in Markdown. It is
separate from the short private **Notes** field and from the **Description** that
an import may have filled in, and it has its own editor.

Open a book and use **Write review** under the **Review** heading, or **Edit**
next to it when a review already exists. The editor has four fields:

| Field | Purpose |
|-------|---------|
| Review title | Optional headline for the review |
| Review | The write-up itself, in Markdown. Required |
| Quote from the book | A passage you want to keep, shown below the body |
| This review contains spoilers | Puts the whole review behind a warning a reader has to dismiss |

Use the **Preview** tab to see the rendered result before saving. **Save** creates
the review or replaces the stored one, and **Delete review** removes it after
asking once. Deleting a book deletes its review with it.

### Markdown

Reviews support the common Markdown syntax: headings, bold, italic,
strikethrough, links, lists, block quotes, code, and tables. Links may point at
`http`, `https`, and `mailto` targets and open in a new tab. Text that looks like
HTML is displayed as text instead of being interpreted, so pasted markup cannot
change how the page looks, and only the link schemes above reach a `href`.

### Spoilers

Two mechanisms keep a readable review from giving the ending away, and they hide
things by different amounts:

- **Whole review.** Tick **This review contains spoilers** and the review is not
  drawn at all. A warning with a **Show review** button stands in its place, and
  the text of the review only reaches the page once a reader asks for it.
- **Single passage.** Wrap a phrase in double pipes, like
  `||the butler did it||`, and it renders as a blurred pill inside the text. Click
  it, or move to it with Tab and press Enter or Space, to reveal that one phrase.
  The hidden words are kept from a screen reader until then, so the phrase is out
  of reach of whoever is listening as well as whoever is looking.

A blurred passage is a courtesy to the person reading over your shoulder, not a
lock: its words stay in the page behind the blur, so a reader who goes looking
can have them. A whole review behind the warning is the stronger of the two,
because it is simply not there until it is opened.

In a collapsed preview of a long review, inline spoilers are replaced by an
ellipsis, so nothing is hidden in plain text before the review is opened.

### Sharing

A review is shared only when a profile URL has the **Reviews** section switched
on, which it is not by default. See
[URL/Profile Sharing](/guide/using-librislog/profile#url-profile-sharing). Your
private notes and a book's description are never part of a shared profile, review
switched on or not.

## Covers

### Automatic Cover Search

When adding a book, the app automatically searches for cover images from:
- AbeBooks
- Open Library
- Amazon
- Hardcover

### Cover Picker

If automatic search doesn't find a suitable cover, you can:
- Upload an image file
- Paste an image URL
- Trigger a manual cover search

### Cover Caching

Downloaded covers are cached locally in the `COVERS_DIR` directory to avoid repeated external requests.

## Search

- Search books by title, author, or tags using the search bar — the result count updates as you type
- Field-specific queries are supported, e.g. `author:Murakami`, `availability:owned`, or `tag:fantasy`. See the [search syntax reference](/guide/using-librislog/search) for the full list of prefixes and examples.
- Press **Enter** to open the dedicated search results page with a full results grid, load-more pagination, and the same book detail interaction as the library
- From any page, navigate directly to `/search?q=your+query` for quick access

## Sort

- Sort by title, date added, date started, date finished, rating, or series
- Sort order: ascending or descending
- **Series** groups the library by the series name on each book. Inside a group the books are ordered by volume number, lowest first, and that volume order stays ascending even when you sort the series names descending. Volume numbers are compared as numbers rather than as text, so volume 978 comes after volume 2. A book with no series sorts after every book that has one, in both directions, and inside a group a book with no volume number sorts last. Series names are compared as plain text, so an accented or misspelled variant forms its own group.
- Set the two values in the [book edit drawer](#editing-books): **Series** and **Volume** sit in the form beside publisher, publication year, page count, and language.

## View Modes

Switch between grid view (cover-focused) and list view (compact) using the view toggle.
