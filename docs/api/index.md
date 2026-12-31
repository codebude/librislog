# API Documentation

LibrisLog provides a full REST API with interactive documentation.

## Interactive API Docs

Two documentation interfaces are available when the backend is running:

- **Swagger UI**: `http://localhost:8000/api/docs`
- **ReDoc**: `http://localhost:8000/api/redoc`

The OpenAPI schema is also available at:
- **JSON**: `http://localhost:8000/api/openapi.json`

## Authentication

All API endpoints (except health check and documentation) require authentication via an API key.

### Creating an API Key

1. Log in to the web application
2. Go to your Profile page
3. Scroll to the "API Keys" section
4. Click "Create API Key"
5. Enter a description (optional)
6. Copy the key immediately — it is shown only once

![API Keys](/screenshots/profile-api-keys.png)

### Using an API Key

Include the key in the `X-API-Key` header with every request:

```bash
curl -H "X-API-Key: YOUR_KEY_HERE" http://localhost:8000/api/books
```

### Example Request

```bash
# List all books
curl -H "X-API-Key: YOUR_KEY_HERE" \
  http://localhost:8000/api/books

# Create a new book
curl -X POST \
  -H "X-API-Key: YOUR_KEY_HERE" \
  -H "Content-Type: application/json" \
  -d '{"title": "The Great Gatsby", "authors": ["F. Scott Fitzgerald"]}' \
  http://localhost:8000/api/books
```

### Book author fields

Book responses contain two author fields:

- `author` — **deprecated**. The **joined** string of all authors (e.g. `"Neil Gaiman, Terry Pratchett"`). Kept for backward compatibility with existing consumers; use `authors` instead.
- `authors` — the **list** of individual author names (e.g. `["Neil Gaiman", "Terry Pratchett"]`).

The `author` field is marked as **deprecated** in the OpenAPI spec (visible in Swagger UI) on all book schemas. It still works but may be removed in a future release.

When creating a book you must provide at least one author — either `authors` as a list, or the legacy `author` string. If both are sent, `authors` takes precedence. A request with neither (or with an empty `authors` list) is rejected with a `422` validation error.

Books have an optional nullable `medium` field. Accepted values are `Print`, `eBook`, `Audiobook`, `Comic / Graphic Novel`, and `Magazine / Newspaper`. Omit it or send `null` when the medium is not known. Books can be filtered with `GET /api/books?medium=Audiobook` or searched with `q=medium:audiobook`.

Books also have optional nullable `series` and `volume_number` fields. `series` is free text: surrounding whitespace is removed when the value is stored, so a `series` that is empty or whitespace-only is stored as `null` exactly like an explicit clear, and the 255 character limit counts the stripped name, which means a 255 character name inside padding is stored while a longer name is rejected with a `422` validation error. `volume_number` is a whole number of zero or higher, and a negative value is rejected with a `422` validation error rather than stored or clamped. A boolean is rejected the same way: JSON `true` is not volume 1 and `false` is not volume 0, so `{"volume_number": true}` on create or update is a `422` rather than a book shelved at the first or the last volume. Omit either field or send `null` when the value is not known. Books can be searched with `q=series:Dune` or sorted with `GET /api/books?sort=series&order=asc`.

For updates, `author`/`authors` are optional; if you send an empty `authors` list the book's authors are cleared.

The legacy `author` string is **parsed on commas, tag-style** (e.g. `"Isaac Asimov, Frank Herbert"` becomes two authors). This only applies to the API create/update path. It differs from **file import** (CSV/JSON/XLSX), where a single author string is split on `;`, ` & `, or ` and ` — never on commas — so a name like `"Asimov, Isaac"` stays one author. See [Import & Export](../guide/using-librislog/import-export.md) for the import behaviour.

# Update reading status
curl -X POST \
  -H "X-API-Key: YOUR_KEY_HERE" \
  -H "Content-Type: application/json" \
  -d '{"new_status": "read"}' \
  http://localhost:8000/api/books/1/transition-status
```

## Key Endpoints

### Books

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/books` | List all books |
| POST | `/api/books` | Create a book |
| GET | `/api/books/{id}` | Get book details |
| PUT | `/api/books/{id}` | Update book |
| DELETE | `/api/books/{id}` | Delete book |
| POST | `/api/books/{id}/transition-status` | Change reading status |

### Reviews

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/books/{id}/review` | Get the review, or `null` when the book has none |
| PUT | `/api/books/{id}/review` | Create or replace the review (one per book) |
| DELETE | `/api/books/{id}/review` | Delete the review, `204` whether or not one existed |

A review holds a `body` (markdown, required, up to 50000 characters), an optional
`title` (up to 200 characters) and `quote` (up to 2000 characters), and a
`contains_spoiler` flag. It is a sub-resource of the book: the review never
appears in a book payload, in the library list, or in an export. Deleting a book
deletes its review.

### Progress

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/books/{id}/progress` | List progress entries |
| POST | `/api/books/{id}/progress` | Add progress entry |
| PATCH | `/api/books/{id}/progress/{entry_id}` | Update progress date |
| DELETE | `/api/books/{id}/progress/{entry_id}` | Delete progress entry |

### Statistics

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/statistics` | Full statistics |
| GET | `/api/statistics/pages-per-day` | Daily page breakdown |

### Data Hygiene

| Method | Endpoint | Description |
|--------|----------|-------------|
| POST | `/api/hygiene/bulk-metadata` | Set a bulk-editable metadata field on owned books |

`POST /api/hygiene/bulk-metadata` currently supports only the `series` field. A bulk set overwrites the selected books' existing series values. At most 500 book ids can be sent in one request.

```json
{
  "book_ids": [12, 14, 18],
  "field": "series",
  "value": "The Stormlight Archive"
}
```

`value` must be a string whose stripped form holds 1 to 255 characters: surrounding spaces are ignored and the limit counts the name itself. An explicit JSON `null` clears the series instead. Empty strings, whitespace-only strings, numbers, and names longer than 255 characters after stripping are rejected.

The response reports real write and skip counts. A book whose stored value already equals the requested value is skipped rather than rewritten, and its id appears in `skipped_ids`.

```json
{
  "updated": 2,
  "skipped": 1,
  "skipped_ids": [14]
}
```

The endpoint returns these endpoint-specific error bodies:

- Empty id list: `422` with `{"detail": "book_ids must not be empty"}`.
- More than 500 ids: `422` with `{"detail": "At most 500 books can be updated at once"}`.
- Blank series value: `422` with `{"detail": "series must not be empty"}`.
- Non-string, non-null series value: `422` with `{"detail": "series must be a string"}`.
- Series value longer than 255 characters after stripping: `422` with `{"detail": "series must be at most 255 characters"}`.
- Any id that is missing or belongs to another user: `404` with `{"detail": "Books not found or not owned: [123]"}`. No books are changed.
- Database failure during the write: `500` with `{"detail": "Batch update failed due to a database error"}`.

An unsupported `field` value receives the standard FastAPI `422` validation response.

### Data Import/Export

| Method | Endpoint | Description |
|--------|----------|-------------|
| POST | `/api/data/export` | Export data |
| POST | `/api/data/import/parse` | Parse import file |
| POST | `/api/data/import/validate` | Validate import |
| POST | `/api/data/import/execute` | Execute import |

### Book Import (External Sources)

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/import/search` | Search external sources |
| GET | `/api/import/search/stream` | Stream search progress |
| POST | `/api/import` | Import a candidate |

`POST /api/import` takes the candidate a search returned plus the possession, medium, and reading status to give the new book. The candidate carries the two series fields like any other book value, and a search by Open Library or Hardcover fills them where the source reports a series, so importing such a result stores the series name and volume number on the new book without you typing either. Both follow the rules on every other write path: `series` is trimmed and then held to 255 characters, and `volume_number` is a whole number of zero or higher, so a negative value or a boolean is refused with a `422` validation error rather than stored. Omit them, or send `null`, to import a book with no series and no volume number. `GET /api/import/search` returns both fields on each candidate.

### Authentication

| Method | Endpoint | Description |
|--------|----------|-------------|
| POST | `/api/auth/setup` | Create first admin (only when no admin exists) |
| POST | `/api/auth/login` | Log in with email and password |
| POST | `/api/auth/logout` | Log out (clear session) |
| GET | `/api/auth/me` | Get current user |
| GET | `/api/auth/csrf` | Get CSRF token |
| POST | `/api/auth/forgot-password` | Request a password reset email (always returns 200) |
| POST | `/api/auth/reset-password` | Reset password using a token from the reset email |

::: details Password Reset Endpoints
These endpoints do not require an API key or session — they are public.

**Forgot Password**

```bash
curl -X POST http://localhost:8000/api/auth/forgot-password \
  -H "Content-Type: application/json" \
  -d '{"email": "user@example.com", "locale": "en"}'
```

Always returns `200` with `{"message": "If the email is registered, a reset link has been sent"}` to prevent user enumeration. The `locale` field is optional (defaults to `en`) and controls the email language.

**Reset Password**

```bash
curl -X POST http://localhost:8000/api/auth/reset-password \
  -H "Content-Type: application/json" \
  -d '{"token": "token-from-email", "password": "new-secure-password"}'
```

Returns `200` on success, `400` if the token is invalid/expired or the password doesn't meet complexity requirements. After a successful reset, all existing sessions for that user are invalidated.
:::

## Error Handling

The API returns standard HTTP status codes:
- `200` — Success
- `201` — Created
- `204` — No content (delete success)
- `400` — Bad request
- `401` — Unauthorized (missing or invalid API key)
- `404` — Not found
- `409` — Conflict (e.g., duplicate ISBN)
- `422` — Validation error

Error responses include a JSON body with details:
```json
{
  "detail": "Book not found"
}
```
