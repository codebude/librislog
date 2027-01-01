"""
Local cover image storage service.

Downloads cover images from external URLs, stores them on disk with an atomic
write, and returns the local filename.  Callers fall back to the original URL
when this module returns ``None``.
"""

import hashlib
import logging
import os
from dataclasses import dataclass
from enum import Enum
from pathlib import Path
from typing import Any, Optional, Protocol

import httpx
from sqlalchemy import text
from sqlmodel import Session, col, select

from app.config import settings
from app.models import Book

logger = logging.getLogger(__name__)


class CoverRefusal(str, Enum):
    """Why a cover was refused. The value is machine readable and stable.

    These categories are the only thing this module reports about a refused
    cover: they name what the user can act on, and they never carry a URL, an
    address, or anything else learned from a response or a redirect. Keep the
    set small and add a category only when the fix the user has to make is
    genuinely different.
    """

    UNSUPPORTED_SCHEME = "unsupported_scheme"
    UNENCODABLE_URL = "unencodable_url"
    UNSAFE_ADDRESS = "unsafe_address"
    REDIRECT_REFUSED = "redirect_refused"
    FETCH_FAILED = "fetch_failed"
    NOT_AN_IMAGE = "not_an_image"


class RedirectSafetyError(Exception):
    """Marker base for refusals raised by the redirect safety layer.

    :mod:`app.services.cover_import` raises ``UnsafeRedirectError`` and
    ``TooManyRedirectsError`` when a URL or a redirect hop fails its checks.
    Both derive from this marker so :func:`download_cover` can tell a refused
    redirect apart from an ordinary transport failure without importing
    ``cover_import``, which imports this module.
    """


@dataclass(frozen=True)
class CoverDownload:
    """Outcome of one cover download attempt.

    Attributes:
        filename: The stored local filename on success, None when no cover was
            stored.
        reason: The :class:`CoverRefusal` category of the refusal, or None on
            success. It is safe to show to a user; the log line the refusal
            produced holds the details that are not.
    """

    filename: str | None = None
    reason: CoverRefusal | None = None

    @property
    def stored(self) -> bool:
        """True when a cover file was written."""
        return self.filename is not None

_MIN_COVER_BYTES: int = 1_000

_CONTENT_TYPE_TO_EXT: dict[str, str] = {
    "image/jpeg": ".jpg",
    "image/png": ".png",
    "image/gif": ".gif",
    "image/webp": ".webp",
}


class CoverFetcher(Protocol):
    """The part of ``httpx.AsyncClient`` that :func:`download_cover` relies on.

    Callers that need to constrain how the request is actually made, such as
    the redirect-checking client of the cover import, can pass any object with
    an awaitable ``get`` instead of a bare HTTP client.
    """

    async def get(self, url: str, **kwargs: Any) -> httpx.Response:
        """Fetch *url* and return its response."""
        ...


async def download_cover(
    url: str,
    covers_dir: str | Path,
    client: httpx.AsyncClient | CoverFetcher,
    user_id: int,
) -> str | None:
    """Download a cover image and persist it locally.

    Convenience wrapper over :func:`attempt_cover_download` for callers that
    only branch on success. Callers that must tell the user *why* a cover was
    refused call :func:`attempt_cover_download` directly.

    Args:
        url: External URL of the cover image.
        covers_dir: Directory where cover files are stored.
        client: Anything with an awaitable ``get``, normally an
            ``httpx.AsyncClient``, used for the download.

    Returns:
        The local filename (e.g. ``"abc123def456.jpg"``) on success, or
        None if the download failed or the image did not pass validation. A
        URL that can not be encoded at all is treated as a failed download.
    """
    outcome = await attempt_cover_download(url, covers_dir, client, user_id)
    return outcome.filename


async def attempt_cover_download(
    url: str,
    covers_dir: str | Path,
    client: httpx.AsyncClient | CoverFetcher,
    user_id: int,
) -> CoverDownload:
    """Download a cover image and report a category when it is refused.

    Every refusal is written to the log with the URL and the underlying
    exception, and returned as a bare :class:`CoverRefusal` category. Nothing
    learned from the response, and no redirect target, travels back in the
    return value, so a caller can put ``reason`` straight into a UI payload.

    Args:
        url: External URL of the cover image.
        covers_dir: Directory where cover files are stored.
        client: Anything with an awaitable ``get``, normally an
            ``httpx.AsyncClient``, used for the download. A caller that needs
            redirect validation passes a
            :class:`~app.services.cover_import.SafeRedirectClient`, whose
            refusals arrive as :class:`RedirectSafetyError`.
        user_id: Owner of the cover.

    Returns:
        A :class:`CoverDownload`: ``filename`` on success, otherwise ``reason``
        naming the refusal category.
    """
    covers_path = Path(covers_dir)

    try:
        # The digest doubles as the local filename, so a URL that can not be
        # encoded, such as one whose path carries a lone surrogate, has neither
        # a deduplication key nor a filename. Refuse it with the same warning
        # plus None policy as any other unfetchable cover, rather than letting
        # UnicodeEncodeError escape into the caller's request or import loop.
        digest = hashlib.sha256(url.encode()).hexdigest()[:32]
    except UnicodeEncodeError as exc:
        logger.warning("Cover URL can not be encoded (%s), skipping cover: %s", exc, repr(url))
        return CoverDownload(reason=CoverRefusal.UNENCODABLE_URL)

    prefix = f"{user_id}__"

    # Deduplication: if any file with this digest already exists, skip download.
    existing = list(covers_path.glob(f"{prefix}{digest}.*"))
    if existing:
        logger.debug("Cover already cached: %s", existing[0].name)
        return CoverDownload(filename=existing[0].name)

    try:
        resp = await client.get(url)
        resp.raise_for_status()
        body = resp.content
    except RedirectSafetyError as exc:
        # The redirect layer already names the refused hop in its message, but
        # that hop is not user supplied: a public host can redirect to an
        # internal address, and echoing it back would disclose an address the
        # browser never sent. Log the detail, return only the category.
        logger.warning("Cover download refused for %s: %s", url, exc)
        return CoverDownload(reason=CoverRefusal.REDIRECT_REFUSED)
    except Exception as exc:
        logger.warning("Cover download failed for %s: %s", url, exc)
        return CoverDownload(reason=CoverRefusal.FETCH_FAILED)

    if len(body) < _MIN_COVER_BYTES:
        logger.warning("Cover too small (%d bytes) for %s — skipping", len(body), url)
        return CoverDownload(reason=CoverRefusal.NOT_AN_IMAGE)

    content_type = resp.headers.get("content-type", "").split(";")[0].strip()
    if not content_type.startswith("image/"):
        logger.warning(
            "Cover content-type not an image (%s) for %s — skipping",
            content_type,
            url,
        )
        return CoverDownload(reason=CoverRefusal.NOT_AN_IMAGE)

    ext = _CONTENT_TYPE_TO_EXT.get(content_type, ".jpg")
    filename = f"{prefix}{digest}{ext}"
    tmp_path = covers_path / f"{filename}.tmp"
    final_path = covers_path / filename

    try:
        covers_path.mkdir(parents=True, exist_ok=True)
        tmp_path.write_bytes(body)
        os.replace(tmp_path, final_path)
    except OSError as exc:
        logger.error("Failed to write cover %s: %s", filename, exc)
        return CoverDownload(reason=CoverRefusal.FETCH_FAILED)

    logger.debug("Cover saved: %s (%d bytes)", filename, len(body))
    return CoverDownload(filename=filename)


def local_cover_filename(cover_url: str | None) -> str | None:
    """Extract a local cover filename from a stored ``/api/covers/...`` URL.

    Args:
        cover_url: A URL path like ``/api/covers/abc123.jpg`` or None.

    Returns:
        The filename portion (e.g. ``"abc123.jpg"``) or None if the URL does
        not match the expected pattern.
    """
    if not cover_url or not cover_url.startswith("/api/covers/"):
        return None

    return safe_cover_filename(cover_url.removeprefix("/api/covers/"))


def safe_cover_filename(filename: str | None) -> str | None:
    """Validate a cover filename and reject path traversal attempts.

    Args:
        filename: A candidate filename or None.

    Returns:
        The filename if safe, or None if it contains path separators or
        parent directory references.
    """
    if not filename or "/" in filename or "\\" in filename or ".." in filename:
        return None
    return filename


def resolve_cover_path(covers_dir: str | Path, filename: str | None) -> Path | None:
    """Return the absolute path for a safe cover filename.

    Args:
        covers_dir: Directory where cover files are stored.
        filename: A candidate filename or None.

    Returns:
        An absolute Path if the filename is safe, or None otherwise.
    """
    safe_filename = safe_cover_filename(filename)
    if not safe_filename:
        return None
    return Path(covers_dir) / safe_filename


def save_uploaded_cover(
    body: bytes,
    content_type: str,
    covers_dir: str | Path,
    user_id: int,
) -> str | None:
    """Persist an uploaded cover image locally.

    Args:
        body: Raw image bytes from the upload.
        content_type: MIME type declared by the client (e.g. ``"image/jpeg"``).
        covers_dir: Directory where cover files are stored.

    Returns:
        The local filename on success, or None if validation failed.
    """
    ct = content_type.split(";")[0].strip()
    if not ct.startswith("image/"):
        logger.warning("Uploaded cover not an image: %s", ct)
        return None

    if len(body) < _MIN_COVER_BYTES:
        logger.warning("Uploaded cover too small: %d bytes", len(body))
        return None

    covers_path = Path(covers_dir)
    digest = hashlib.sha256(body).hexdigest()[:32]
    prefix = f"{user_id}__"

    # Deduplication: if any file with this digest already exists, skip write.
    existing = list(covers_path.glob(f"{prefix}{digest}.*"))
    if existing:
        logger.debug("Uploaded cover already cached: %s", existing[0].name)
        return existing[0].name

    ext = _CONTENT_TYPE_TO_EXT.get(ct, ".jpg")
    filename = f"{prefix}{digest}{ext}"
    tmp_path = covers_path / f"{filename}.tmp"
    final_path = covers_path / filename

    try:
        covers_path.mkdir(parents=True, exist_ok=True)
        tmp_path.write_bytes(body)
        os.replace(tmp_path, final_path)
    except OSError as exc:
        logger.error("Failed to write uploaded cover %s: %s", filename, exc)
        return None

    logger.debug("Uploaded cover saved: %s (%d bytes)", filename, len(body))
    return filename


def delete_cover_file(filename: str, covers_dir: str | Path) -> bool:
    """Delete a cached cover file if it exists.

    Args:
        filename: The cover filename to delete.
        covers_dir: Directory where cover files are stored.

    Returns:
        True if the file was deleted or did not exist, False on error.
    """
    path = resolve_cover_path(covers_dir, filename)
    if path is None:
        return False

    try:
        path.unlink(missing_ok=True)
    except OSError as exc:
        logger.warning("Failed to delete cover %s: %s", filename, exc)
        return False

    logger.debug("Deleted cover: %s", filename)
    return True


def cleanup_orphan_covers(session: Session, grace_minutes: int = 60) -> int:
    """Delete cover files on disk that are no longer referenced by any book.

    Only files older than *grace_minutes* are considered for deletion, to
    avoid removing covers that were just uploaded but not yet saved to the
    book entry.

    Args:
        session: Database session for querying book cover URLs.
        grace_minutes: Minimum age in minutes before an orphaned file is
            eligible for deletion. Defaults to 60.

    Returns:
        Number of orphaned files deleted.
    """
    import time

    covers_path = Path(settings.covers_dir)
    if not covers_path.exists():
        return 0

    referenced = {
        url.removeprefix("/api/covers/")
        for url in session.exec(select(Book.cover_url).where(col(Book.cover_url).is_not(None))).all()
        if url and url.startswith("/api/covers/")
    }

    cutoff = time.time() - (grace_minutes * 60)
    deleted = 0
    for filename in covers_path.iterdir():
        if filename.is_file() and filename.name not in referenced:
            try:
                if filename.stat().st_mtime > cutoff:
                    logger.debug("Skipping recently modified cover: %s", filename.name)
                    continue
                filename.unlink()
                logger.info("Deleted orphaned cover: %s", filename.name)
                deleted += 1
            except OSError as exc:
                logger.warning("Failed to delete orphaned cover %s: %s", filename.name, exc)

    return deleted
