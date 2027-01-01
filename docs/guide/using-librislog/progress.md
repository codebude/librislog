# Progress Tracking

Track your reading progress with page-level granularity. Each update is recorded in a log, giving you a complete history of your reading journey.

## Updating Progress

For books with a page count, open the book detail view and drag the progress slider or type the current page number. Clicking or tabbing into the current-page field selects its contents, so typing a new number replaces the old one directly. Progress is saved automatically when you release the slider or blur the input. In the library, the card overflow menu's **Mark as read** action can also finish a book in one step: it marks the book as read and logs the final page as progress (unless progress is already complete or the page count is unknown, in which case only the status changes). The same menu's **Mark as currently reading** action records no progress: it only switches the reading status, changing no other field but the reading dates (and fills the start date when your reading date settings ask for it).

![Progress slider and percentage in the book detail view](/screenshots/progress-detail.png)

## Progress Log

Each book maintains a progress log showing the history of page updates:

- Date and time of each entry
- Page number reached
- Actions to edit or delete individual entries

The log is append-only — each update adds a new entry rather than modifying the previous one.

![Progress log with entry history](/screenshots/progress-log.png)

### Editing an Entry

Click the edit button next to a progress log entry to change its date. This is useful if you forgot to log progress on the correct day. The page number cannot be changed — instead, add a new entry with the corrected page.

![Editing a progress entry date](/screenshots/progress-entry-edit.png)

### Deleting an Entry

Click the delete button next to an entry to remove it from the log. A confirmation prompt appears before deletion.

## Reading Percentage

For books with a page count, the detail view shows your current page, total pages, reading percentage, and a visual progress bar.

## Reading Sessions & Re-reads

Books can be read more than once. Each reading is tracked as its own session with independent dates and progress.

- **Read again** (book detail dialog, for finished books): starts a fresh reading today, keeping all earlier sessions and progress untouched. Use this for a genuine re-read.
- **Changing status from "read" to "currently reading"** (edit drawer): the legacy correction path. It can keep the previous finish date or clear it, and may leave the book in a "currently reading" state that still carries the old finish date. Use this only to correct a book's status, not to re-read it.

For books that already have reading sessions, the start and finish dates are mirrors of the session and are read-only in the edit drawer; edit them via the reading history instead.
