# Data Hygiene

The Data Hygiene page helps you find and fix books with missing metadata. It's accessible from your **Profile → Manage my data → Data Hygiene**.

## Attribute Filtering

The page lists books that are missing one or more of the tracked attributes. Use the chip buttons at the top to filter by specific attributes:

- **Single attribute**: Click a chip to show only books missing that specific field
- **Multiple attributes**: Click several chips to narrow down further
- **Match mode**: Toggle between "Match any" (OR logic — book missing any selected attribute) and "Match all" (AND logic — book must miss all selected attributes)
- **Default view**: With no chips selected, all books missing at least one tracked attribute are shown

Tracked attributes: author, ISBN, publisher, published year, blurb, language, subtitle, page count, cover, and medium.

An attribute counts as missing when its field is empty or holds nothing but whitespace (spaces, tabs, or line breaks), and for page count and published year when it holds `0`. One definition drives all three views on the page: the missing count on each chip, the filter behind that chip, and the badges in the **Missing** column. A book a chip counts is therefore always a book that chip lists, so a book with a publication year of `0` appears under the published year chip and can be corrected from here.

## Reviewing Missing Data

Each row in the table shows:
- Book title, author, ISBN, and publisher
- A "Missing" column with badges for each missing attribute

Select individual books or use the checkbox in the header to select all visible books. The action bar at the bottom appears once at least one book is selected.

## Batch Editing

The batch action bar lets you update multiple books at once:

1. **Select books** using the checkboxes
2. **Pick a field** from the dropdown (only attributes that are missing in the selected books appear)
3. **Enter a value:** text fields get a text input, numeric fields (page count, year) get a number input, and the medium gets a closed dropdown of the five formats (Print, eBook, Audiobook, Comic / Graphic Novel, Magazine / Newspaper)
4. **Click "Apply to selected"** to open a confirmation dialog showing a preview of affected books
5. **Confirm** to apply the change

The page count and year boxes take whole numbers only: decimals, signed values, and absurdly long digit strings are refused with a message and nothing is sent. Switching the selected field discards a value you typed for the previous field. For the year, entering `0` stores `0`, while an empty box clears the year.

### ISBN

Each of your books must have a different ISBN. Bulk-setting an ISBN that another of your books already holds is refused with "This ISBN is already used by another book." and the whole batch is rolled back, so no selected book is left half-updated.

### Cover URL

When setting `cover_url`, the app validates the URL, downloads the image, and stores it locally. If the download fails, that book is skipped and reported in the result summary.

### Language

Language values are normalized to uppercase; invalid ISO codes are rejected.

### Published Year

No lower bound is enforced, so ancient or religious texts (e.g., the Bible) can be entered with years before 1000.

## Success & Error States

- **All complete**: When no books are missing data, a green success message appears
- **Filtered complete**: When specific attributes are selected and all books have them, a tailored success message is shown
- **Errors**: API errors are displayed in an alert banner; dismiss it to try again

## See Also

- [Mass Tag Editor](/guide/using-librislog/mass-tag-editor) — add or remove tags on many books at once
- [Missing Covers Workflow](/guide/using-librislog/missing-covers) — dedicated one-at-a-time workflow for assigning book covers
