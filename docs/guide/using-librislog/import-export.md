# Import & Export

LibrisLog provides multiple ways to get data in and out of the system, ensuring your library is always portable.

## Book Import

### Search Import

The most common way to add books is by searching external sources:

1. Click "Add Book" in the library
2. Enter a title, author, or ISBN in the search box
3. The app queries:
   - **Open Library** (no key required)
   - **BnF** (no key required; strong French-language coverage)
   - **Inventaire.io** (no key required; ISBN searches only, provides cover images)
   - **Library of Congress** (no key required; US/English coverage, unencrypted HTTP)
   - **Deutsche Nationalbibliothek** (no key required; strong German-language coverage, umlauts transliterated in titles)
   - **Hardcover.app** (if `HARDCOVER_APP_API_TOKEN` is set **and** `HARDCOVER_IMPORT_SEARCH_ENABLED=true` — see [API Keys](/guide/api-keys))
   - **Google Books** as a fallback (if `GOOGLE_BOOKS_API_KEY` is set **and** `GOOGLE_BOOKS_IMPORT_SEARCH_ENABLED=true` — see [API Keys](/guide/api-keys))

   Every source can be disabled individually. Hardcover and Google Books are set to
   `false` in `.env.example` because they need credentials; see
   [Configuration](/guide/configuration).
4. Select a result to import with full metadata and cover
5. Choose an availability value and, optionally, a medium (Print, eBook, Audiobook, Comic / Graphic Novel, or Magazine / Newspaper) before saving

### ISBN Barcode Scan

On mobile devices:
1. Tap the scan button in the import dialog
2. Point the camera at an ISBN barcode
3. The app detects the barcode and searches automatically
4. Pick the search result and select an availability value and optional medium before saving

### Manual Entry

If no search results are found, enter book details manually. Title, author, page count, and availability are required; all other fields, including medium, are optional.

Authors can be added as multiple values: type a name and press **Enter** (or pick a suggestion) to add a chip. A book can have any number of authors. Commas inside an author name (e.g. `Asimov, Isaac`) are preserved — they are not treated as separators.

### Search Import

When a search source returns multiple authors for a book (e.g. Open Library, Google Books, or Hardcover), the app keeps them as a list and creates one author per entry. Sources that return a single combined string are split only on `;`, ` & `, or ` and ` — never on commas.

## Data Export

Export your entire library or subsets of data:

### Export Formats

| Format | Description |
|--------|-------------|
| **JSON** | Complete data with all metadata and relationships |
| **CSV** | Tabular format, one row per book |
| **ZIP** | Combined JSON + cover images |

### Export Datasets

Choose which data to include:
- Books (full metadata)
- Reading progress entries
- Tags
- Reading sessions (re-read history, flat view)
- Cover images

Reading sessions (re-read history) are exported as a flat `sessions` dataset (book-ID-referenced) for auditing. The import wizard does not restore re-read history: each imported book gets a single reading session derived from its start/finish dates. Full re-read history is preserved only through [backup and restore](./administration), which copies the whole database.

**Older exports and backups:** A JSON export or a full backup made with an older LibrisLog version (before reading sessions) imports fine. Each imported book gets a single reading session derived from its start/finish dates, and the existing statistics, timeline and progress behave exactly as before. Full backups created by older releases are migrated automatically when restored (the schema is upgraded on restore).

### Export Process

1. Go to the Data page
2. Select datasets and format
3. Click Export
4. Download the generated file

## Data Import

Import data from external sources:

![Data Import](/screenshots/data-import.png)

### Supported Formats

- **JSON** — LibrisLog export format
- **CSV** — Custom field mapping supported
- **Excel (XLSX)**: Custom field mapping supported

The JSON export mirrors the API shape: `author` is the joined string (separated with `; `), `authors` is the list of names, and `tags` is a list of tag names. All three round-trip through the adaptive import.

For CSV files, a **delimiter** field appears once a `.csv` file is selected (default `,`). Enter the character your file uses to separate columns (e.g. `;` for German/Excel exports) before clicking **Parse file**.

Excel support covers `.xlsx` and `.xlsm` workbooks. LibrisLog reads the workbook's **active worksheet**: the first non-empty row must contain the column headers and every following row is treated as a record. Cell values are read as stored, so percentages, currency, and leading zeros are imported as displayed rather than recomputed, and formula cells use their cached result (a formula without a cached value is imported as empty). If a workbook has several worksheets, save the one you want to import as the active sheet, or export that sheet to CSV first. The parsed sheet name is shown next to the row and field counts after parsing.

### Field Mapping

When importing CSV, map source columns to LibrisLog fields:
- Source field dropdown shows all columns from the CSV
- Target field shows available LibrisLog properties
- Optional transform expressions (Python) for data conversion

`acquisition_status` is required for imports. Map it to one of `owned`, `borrowed`, `digital_access`, `to_acquire`, or `not_owned_anymore`; use a transform when the source file uses different names.

The optional `rating` field accepts whole numbers and decimals from 1.0 to 5.0; values are rounded to one decimal place on import (for example `4.25` becomes `4.3`). Exports write integral ratings without a decimal point (`4`) and fractional ratings with one decimal (`4.5`), so exported files re-import with the same values.

The optional `medium` field can be mapped to `Print`, `eBook`, `Audiobook`, `Comic / Graphic Novel`, or `Magazine / Newspaper`. Existing exports include this field and preserve an unset medium as empty/null.

The optional `series` and `volume_number` fields are the two halves of a place in a series. `series` is free text and is stored with its surrounding spaces removed, so a cell that is empty or holds only spaces is stored as no series. Series names are compared as plain text, so `Dune` and `dune` are two different series and an imported name is not matched to one you already type differently. `volume_number` is a whole number of zero or higher: whole numbers only (`2.5` fails the row, and so does text like `tome II`), and a negative number fails the row rather than being stored or rewritten to zero. A column named `Series`, `Volume`, `Volume number`, or `Tome` is matched to them automatically. Both are exported for every book, with a book that has neither written as two empty cells, so a backup carries a shelf and the volume order inside it and a restore gives them back. Of the built-in metadata sources only Open Library and Hardcover report a series at all, and Open Library carries one for only a few of the docs it returns (its French coverage is the weakest), so for most titles the two fields are filled by hand in the book form, by the Mass Tag Editor's bulk **Series** action, or by columns of your own file. See [sorting the library by series](/guide/using-librislog/library#sort).

`date_added` is importable too — useful when migrating from another tool so the original "added to library" dates are preserved (the LibrisLog JSON export includes it, so exports round-trip losslessly). If a row has no `date_added`, the import timestamp is used.

#### Authors are adaptive

The import target field is **`authors`**. Its source value adapts:

- **Array value** (e.g. a JSON `authors` list) → each array entry becomes a separate author.
- **String value** (e.g. a CSV cell) → normally becomes **one** author, and commas inside the name are preserved, so `"Asimov, Isaac"` stays a single author. To encode several authors in a single cell, separate them with `;`, ` & `, or ` and ` (e.g. `"Frank Herbert; Brian Herbert"`). This is how the CSV export writes the dedicated `authors` column, so exports round-trip losslessly.

The import preview shows how each row's author value will be interpreted before you import.

The `tags` field is adaptive too: a JSON `tags` array contributes one tag per entry, while a comma-separated string (CSV) is split on commas.

### Transform DSL

Per-field Python expressions allow data transformation:
```python
# Examples:
value.upper()              # Convert to uppercase
str(int(value))            # Convert to integer then back to string
"https://example.com/" + value  # Prefix a URL
```

Available variables:
- `value` — The field value
- `row` — The entire row as a dictionary
- `context` — Import context (not commonly used)

### Predefined Mappings

Common import formats have predefined mappings:
- **Goodreads Export** — Maps Goodreads CSV columns automatically
- **Bookstats Export** — Maps the German "Bookstats" Excel/CSV export, translating German reading/acquisition/medium values, converting Excel serial dates, and merging `Genre` and `Kategorie` into tags

### Validation

Before importing:
1. Parse and preview the data
2. Review transformed rows
3. Check for errors
4. Validate the full dataset

The import process shows progress with a count of imported and failed rows.

### Cover images in an import

The optional `cover_url` field takes an HTTP(S) URL to an image. LibrisLog downloads
each cover itself and stores a local copy in `COVERS_DIR`, and it will not request an
address it considers unsafe: loopback, private, link-local, carrier-grade NAT, and
other non-public addresses are refused, as is a redirect that points at one of them.

A cover that cannot be fetched never fails its row. The book is still imported, the
import continues, and `failed` stays unchanged. Instead the completion result lists
the skipped covers under **Covers skipped**, one entry per row with the reason it was
skipped and the cover value from that row:

| Reason shown | What it means |
| --- | --- |
| Not an HTTP(S) URL, so this server never requested it. | The cell is not an `http` or `https` URL, so it was never requested. A relative path or a base64 string lands here. |
| Contains characters this server cannot process. | The value cannot be handled as a URL at all. |
| Points at a private, internal, or unresolvable address, which this server will not request. | The address is one LibrisLog will not request, or the host name does not resolve. |
| Redirected to an address this server will not follow. | The cover host sent the request somewhere unsafe, so the whole fetch was refused. |
| This server could not download the cover. | The host answered with an error, refused the connection, or timed out. |
| Did not return a usable image. | The URL answered but was not an image, or was too small to be a cover. |

The list is capped at 50 entries and says how many further skipped covers are not
listed, so a file with a broken cover on every row still produces a readable result.
The **Simulate** step and the per-row preview warn about an unsafe cover URL before
anything is downloaded, so you can fix the file instead of importing without covers.

Reasons describe the refusal only. A cover host that redirects into a private network
is reported as "Redirected to an address this server will not follow", and the address
it pointed at is written to the server log rather than shown in the browser.

## Backup & Restore

Backup and restore are admin-only features. See [Administration](./administration) for details.

## API Access

For programmatic import/export, use the REST API. See the [API documentation](../../api/) for details.
