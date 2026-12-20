"""OIDC SSO endpoints: login, callback, link, unlink, and status."""

import logging
import threading
from urllib.parse import quote_plus, urlparse, urlunsplit

import sqlalchemy as sa
from fastapi import APIRouter, Depends, HTTPException, Request, status
from fastapi.responses import RedirectResponse
from sqlalchemy.exc import IntegrityError
from sqlmodel import Session, func, select

from app.auth import require_user
from app.auth import start_browser_session
from app.database import get_session
from app.models import AvatarSource, OidcLink, User, UserRole, UserSettings
from app.oidc import get_oidc_client, oidc_is_enabled, oidc_provider_host
from app.oidc_provisioning import (
    derive_display_name,
    derive_user_names,
    email_domain_allowed,
    normalize_groups,
    parse_allowed_email_domains,
    parse_group_role_mapping,
    resolve_group_role,
)
from app.config import settings
from app.schemas import OidcConfigRead, OidcLinkRead
from app.services.avatar import (
    VARIANT_OIDC,
    VARIANT_UPLOAD,
    get_user_image,
    image_has_file,
    upsert_avatar_image,
)
from app.services.avatar_storage import (
    cache_oidc_avatar,
    delete_avatar_file,
    is_safe_oidc_picture_url,
)
from app.time_utils import utcnow

router = APIRouter(prefix="/api/oidc", tags=["oidc"])
logger = logging.getLogger(__name__)

# Serializes OIDC group role demotions in this process (the same pattern as
# app.auth.CREDENTIALS_VERSION_LOCK). It keeps SQLite write contention rare
# across threads; cross-process safety comes from the atomic conditional
# UPDATE in _demote_admin_atomically, so no worker can demote the last admin
# regardless of which process its login runs in.
_ROLE_SYNC_LOCK = threading.Lock()


def _provider_name() -> str:
    """Return the configured OIDC provider display name."""
    return settings.oidc_provider_name


def _provider_id() -> str:
    """Return the configured OIDC provider identifier."""
    return settings.oidc_provider_id


# Human-readable reasons for a blocked unlink, keyed by the code the guard and
# the profile API return. Both codes mean the same thing to the user: unlinking
# here and now would leave them with no way back into the account.
UNLINK_BLOCK_MESSAGES: dict[str, str] = {
    "password_login_disabled": (
        "Unlinking your single sign-on account would lock you out. Password login "
        "is disabled on this LibrisLog instance and automatic account linking is "
        "turned off, so there would be no way left to sign in. An administrator can "
        "enable password login or automatic account linking."
    ),
    "no_local_password": (
        "Unlinking your single sign-on account would lock you out. This account has "
        "no local password and automatic account linking is turned off, so there "
        "would be no way left to sign in. Set a password under Profile > Profile "
        "details first, or ask an administrator to enable automatic account linking."
    ),
}


def oidc_unlink_block_reason(user: User) -> str | None:
    """Return why unlinking *user*'s single sign-on link would lock them out.

    Unlinking is safe when another way back into the account exists: signing in
    with a local password, or having the next single sign-on login relink the
    account automatically through its verified email address. The empty hash a
    freshly provisioned single sign-on account carries is the marker for "no
    local password" (see app.auth.verify_password).
    """
    if settings.oidc_auto_link_by_email:
        return None
    if not settings.password_login_enabled:
        return "password_login_disabled"
    if not user.hashed_password:
        return "no_local_password"
    return None


def _identity_sub(claims: dict) -> str | None:
    """Return the stable external subject from the configured identity claim.

    The value must be a non-empty string. Identity is always read from the
    ID token claims (which authlib validates against the issuer, audience,
    and nonce) and never from the userinfo endpoint fallback.
    """
    raw = claims.get(settings.oidc_claim_sub)
    if not isinstance(raw, str) or not raw.strip():
        return None
    return raw.strip()


def _extract_email(claims: dict) -> str | None:
    """Return the email claim normalized to a lowercase string, if present."""
    raw = claims.get(settings.oidc_claim_email)
    if not isinstance(raw, str):
        return None
    email = raw.strip().lower()
    return email or None


def _email_is_verified(claims: dict) -> bool:
    """Strict check: only the boolean ``True`` counts as verified.

    A string ``"false"``, a missing claim, or any other truthy-looking value
    is treated as not verified.
    """
    return claims.get("email_verified") is True


async def _augment_claims_from_userinfo(
    client,
    token: dict,
    claims: dict,
) -> tuple[dict, bool]:
    """Fill attribute claims missing from the ID token via the userinfo endpoint.

    Only used when JIT provisioning, auto-linking, or group role mapping is
    enabled, and only for attribute claims. The identity claim is never taken
    from this endpoint, and endpoint values never overwrite ID token claims.
    Returns ``(claims, userinfo_failed)``; failures are logged without tokens
    or claim contents and never block a login that does not need the missing
    attributes, but the caller uses the flag to avoid treating un-fetchable
    claims as absent.
    """
    if not (
        settings.oidc_auto_create_users
        or settings.oidc_auto_link_by_email
        or settings.oidc_group_mapping_enabled
    ):
        return claims, False

    wanted = {
        settings.oidc_claim_email,
        "email_verified",
        settings.oidc_claim_name,
        settings.oidc_claim_given_name,
        settings.oidc_claim_family_name,
        settings.oidc_claim_username,
    }
    if settings.oidc_group_mapping_enabled:
        wanted.add(settings.oidc_groups_claim)
    missing = sorted(claim for claim in wanted if claim not in claims)
    if not missing or "access_token" not in token:
        return claims, False

    try:
        extra = await client.userinfo(token=token)
    except Exception:
        logger.warning(
            "OIDC userinfo endpoint lookup failed; continuing with the ID token claims only",
            exc_info=True,
        )
        return claims, True
    if not isinstance(extra, dict):
        return claims, True
    for claim in missing:
        if claim in extra and claim not in claims:
            claims[claim] = extra[claim]
    return claims, False


def _provisioned_role(claims: dict) -> UserRole:
    """Return the role for a newly provisioned OIDC user."""
    if settings.oidc_group_mapping_enabled:
        groups = normalize_groups(claims.get(settings.oidc_groups_claim))
        mapping = parse_group_role_mapping(settings.oidc_group_role_mapping)
        return UserRole(resolve_group_role(groups, mapping, settings.oidc_default_role))
    return UserRole(settings.oidc_default_role)


def _demote_admin_atomically(
    session: Session,
    user: User,
    target: UserRole,
) -> bool:
    """Demote an admin only while another admin still exists, atomically.

    The "another admin exists" condition is part of the UPDATE statement
    itself (via an aliased EXISTS subquery), so the guard cannot be defeated
    by a check-then-update race across threads or worker processes: SQLite
    takes the write lock for the statement, and on other databases the row
    condition is evaluated inside the same write statement. Returns True when
    the demotion applied. ``user.id`` must not be None.
    """
    assert user.id is not None
    user_table = User.__table__
    other_admin = sa.alias(user_table, name="other_admin")
    stmt = (
        sa.update(user_table)
        .where(
            user_table.c.id == user.id,
            user_table.c.role == UserRole.admin,
            sa.exists(
                sa.select(sa.literal(1))
                .select_from(other_admin)
                .where(
                    other_admin.c.role == UserRole.admin,
                    other_admin.c.id != user.id,
                )
            ),
        )
        .values(role=target, updated_at=utcnow())
    )
    result = session.execute(stmt)
    session.commit()
    # Keep the identity-mapped ORM object in sync with the database row.
    session.refresh(user)
    return bool(result.rowcount)


def _sync_role_from_groups(
    session: Session,
    user: User,
    claims: dict,
    *,
    userinfo_failed: bool = False,
) -> None:
    """Align an existing user's role with the group mapping on OIDC login.

    Role sync only runs when the configured groups claim is actually present
    in the validated claims (from the ID token or a successful userinfo
    fallback). An absent or un-fetchable claim leaves the role untouched
    rather than silently demoting an admin to the default role; an explicitly
    present empty list does sync down.

    Never demotes the last remaining admin: the demotion runs as an atomic
    conditional UPDATE that only applies while another admin exists
    (``_demote_admin_atomically``), which is safe across threads and worker
    processes; when it does not apply the change is skipped and a warning is
    logged. ``_ROLE_SYNC_LOCK`` additionally serializes demotions inside this
    process to keep SQLite write contention rare. The user keeps admin until
    another admin exists or an operator adjusts roles through the admin user
    editor.
    """
    if not settings.oidc_group_mapping_enabled or user.id is None:
        return
    if settings.oidc_groups_claim not in claims:
        logger.warning(
            "Skipping OIDC group role sync because the groups claim is absent from the "
            "provider response: provider=%s user_id=%s userinfo_fallback_failed=%s",
            _provider_id(),
            user.id,
            userinfo_failed,
        )
        return
    groups = normalize_groups(claims.get(settings.oidc_groups_claim))
    mapping = parse_group_role_mapping(settings.oidc_group_role_mapping)
    target = UserRole(resolve_group_role(groups, mapping, settings.oidc_default_role))
    if user.role == target:
        return
    if user.role == UserRole.admin and target != UserRole.admin:
        with _ROLE_SYNC_LOCK:
            demoted = _demote_admin_atomically(session, user, target)
        if not demoted:
            logger.warning(
                "Skipped OIDC group role demotion for the last remaining admin: "
                "provider=%s sub=%s",
                _provider_id(),
                claims.get(settings.oidc_claim_sub),
            )
            return
        logger.info(
            "OIDC group role change: provider=%s user_id=%s role %s -> %s",
            _provider_id(),
            user.id,
            UserRole.admin.value,
            target.value,
        )
        return
    logger.info(
        "OIDC group role change: provider=%s user_id=%s role %s -> %s",
        _provider_id(),
        user.id,
        user.role.value,
        target.value,
    )
    user.role = target
    user.updated_at = utcnow()
    session.add(user)
    session.commit()


def _link_row(user_id: int, oidc_sub: str, claims: dict, email: str | None) -> OidcLink:
    """Build an OidcLink row from validated claims."""
    return OidcLink(
        user_id=user_id,
        provider_id=_provider_id(),
        oidc_sub=oidc_sub,
        oidc_email=email,
        oidc_name=derive_display_name(
            claims,
            name_claim=settings.oidc_claim_name,
            given_claim=settings.oidc_claim_given_name,
            family_claim=settings.oidc_claim_family_name,
        ),
    )


def _resolve_linked_or_provisioned_user(
    session: Session,
    oidc_sub: str,
    claims: dict,
    *,
    userinfo_failed: bool = False,
) -> tuple[User | None, str | None]:
    """Find or provision the user for an unlinked OIDC identity.

    Returns ``(user, None)`` on success, ``(None, None)`` when JIT is not
    applicable (the caller then shows the classic not-linked warning), or
    ``(None, message)`` when the login must be rejected with a specific
    reason. Security invariants: an already linked identity is resolved
    before this function is called and always wins; auto-linking never
    touches a user who already has a different OIDC link; the verified-email
    gate and the domain allow-list apply to both JIT paths.
    """
    if not (settings.oidc_auto_create_users or settings.oidc_auto_link_by_email):
        return None, None

    email = _extract_email(claims)
    if email is None:
        return None, (
            "Your single sign-on account did not provide an email address, which "
            "LibrisLog needs to find or create your account."
        )
    if settings.oidc_require_verified_email and not _email_is_verified(claims):
        return None, (
            f"Your email address is not verified with {_provider_name()}. "
            "Verify the address with your provider and sign in again."
        )
    if not email_domain_allowed(email, parse_allowed_email_domains(settings.oidc_allowed_email_domains)):
        return None, "Your email domain is not allowed on this LibrisLog instance."

    existing = session.exec(select(User).where(func.lower(User.email) == email)).first()
    if existing is not None:
        if not settings.oidc_auto_link_by_email:
            return None, (
                "That email address already belongs to a LibrisLog account. Sign in "
                "there and link the single sign-on account in the profile settings, "
                "or have an administrator enable automatic account linking."
            )
        assert existing.id is not None
        existing_link = session.exec(
            select(OidcLink).where(OidcLink.user_id == existing.id)
        ).first()
        if existing_link is not None:
            logger.warning(
                "OIDC auto-link refused because the email match already has a link: "
                "provider=%s sub=%s user_id=%s",
                _provider_id(),
                oidc_sub,
                existing.id,
            )
            return None, (
                "That email address belongs to a LibrisLog account that is already "
                "linked to a different single sign-on identity."
            )
        # Role sync commits its own change; add the link row afterwards so a
        # racing link insert only ever collides at the callback's final commit,
        # where the IntegrityError is handled with a friendly redirect.
        _sync_role_from_groups(session, existing, claims, userinfo_failed=userinfo_failed)
        session.add(_link_row(existing.id, oidc_sub, claims, email))
        logger.info(
            "OIDC auto-linked account by email: provider=%s sub=%s user_id=%s",
            _provider_id(),
            oidc_sub,
            existing.id,
        )
        return existing, None

    if not settings.oidc_auto_create_users:
        return None, None

    firstname, lastname = derive_user_names(
        claims,
        name_claim=settings.oidc_claim_name,
        given_claim=settings.oidc_claim_given_name,
        family_claim=settings.oidc_claim_family_name,
        username_claim=settings.oidc_claim_username,
        email=email,
    )
    user = User(
        firstname=firstname,
        lastname=lastname,
        email=email,
        role=_provisioned_role(claims),
        # A single sign-on account starts with no local password. The empty
        # string is the marker: verify_password() refuses it outright, so local
        # login can never succeed until the owner or an administrator sets one.
        hashed_password="",
    )
    # Single transaction: flush assigns the id, and the account, its settings,
    # and its link commit together. An IntegrityError (email uniqueness race
    # against a concurrent login or an admin-created account, or a colliding
    # oidc_sub or user_id from a racing auto-link) rolls the whole insert back
    # so no orphan User or UserSettings row can remain.
    session.add(user)
    try:
        session.flush()
        assert user.id is not None
        session.add(UserSettings(user_id=user.id, language="en"))
        session.add(_link_row(user.id, oidc_sub, claims, email))
        session.commit()
    except IntegrityError:
        session.rollback()
        logger.warning(
            "OIDC auto-create rolled back on a uniqueness conflict: provider=%s",
            _provider_id(),
        )
        return None, (
            "That email address already belongs to a LibrisLog account, or this "
            "single sign-on identity is already linked elsewhere. Please sign in again."
        )
    session.refresh(user)
    logger.info(
        "OIDC provisioned new account: provider=%s sub=%s user_id=%s role=%s",
        _provider_id(),
        oidc_sub,
        user.id,
        user.role.value,
    )
    return user, None


async def _sync_oidc_avatar(
    session: Session,
    user: User,
    picture: str | None,
    *,
    force_cache: bool = False,
) -> str | None:
    """Update the user's OIDC avatar row from a ``picture`` claim.

    Returns the previous filename when it was replaced and should be deleted
    after the transaction commits.
    """
    if user.id is None:
        return None

    existing = get_user_image(session, user.id, VARIANT_OIDC)
    previous = existing.filename if existing else None

    if not picture:
        if existing:
            existing.external_url = None
            session.add(existing)
        return None

    if not is_safe_oidc_picture_url(picture, oidc_provider_host()):
        logger.warning("Ignoring unsafe OIDC picture URL: %s", picture)
        return None

    needs_cache = force_cache or user.avatar_source == AvatarSource.oidc
    if not needs_cache and (existing is None or not existing.filename):
        # A user who linked OIDC before this feature existed still has no cached
        # file. Cache it on the next login so the profile can offer the option.
        needs_cache = True

    stored = None
    if needs_cache:
        stored = await cache_oidc_avatar(
            picture,
            settings.avatars_dir,
            user.id,
            trusted_private_host=oidc_provider_host(),
        )

    upsert_avatar_image(
        session,
        user.id,
        VARIANT_OIDC,
        stored,
        external_url=picture,
    )
    if previous and stored and previous != stored.filename:
        return previous
    return None


_LOOPBACK_HOSTS = {"localhost", "127.0.0.1", "::1"}


def _is_loopback_host(hostname: str | None) -> bool:
    """Return True for the hostnames browsers use to reach a local machine."""
    return (hostname or "").lower() in _LOOPBACK_HOSTS


def _is_loopback_url(url: str) -> bool:
    """Return True when a configured URL points at a loopback host."""
    try:
        return _is_loopback_host(urlparse(url).hostname)
    except ValueError:
        return False


def _frontend_base_url(request: Request | None = None) -> str:
    """Base URL of the frontend app, used for browser redirects.

    Empty in single-origin (production) deployments, where the backend serves
    the frontend and relative redirects resolve correctly. Set
    ``PUBLIC_APP_URL`` in split-origin (local dev) setups.

    Older ``.env.example`` files shipped ``http://localhost:5173``. If such a
    loopback URL is still configured, it is honored only for requests that
    themselves arrive on a loopback host. Production requests fall back to
    relative redirects instead of sending users to their own localhost.
    """
    base = (settings.public_app_url or "").strip().rstrip("/")
    if not base:
        return ""
    if request is not None and _is_loopback_url(base):
        if not _is_loopback_host(request.url.hostname):
            return ""
    return base


def warn_about_loopback_public_app_url() -> None:
    """Log a startup hint for an old loopback ``PUBLIC_APP_URL`` value."""
    if not (settings.oidc_enabled or settings.mail_server.strip()):
        return
    if _is_loopback_url(settings.public_app_url or ""):
        logger.warning(
            "PUBLIC_APP_URL=%s points to a loopback address. It will only be used "
            "for requests from loopback hosts; production requests use relative "
            "redirects. Remove it or set the public frontend URL.",
            settings.public_app_url,
        )


def _with_frontend_base(path: str, request: Request | None = None) -> str:
    base = _frontend_base_url(request)
    return f"{base}{path}" if base else path


def _frontend_warning_redirect(message: str, request: Request) -> RedirectResponse:
    """Redirect to the frontend login page with an OIDC error message."""
    return RedirectResponse(
        url=_with_frontend_base(f"/login?oidc_error={quote_plus(message)}", request),
        status_code=302,
    )


def _frontend_success_redirect(request: Request) -> RedirectResponse:
    """Redirect to the frontend callback page on successful login."""
    return RedirectResponse(
        url=_with_frontend_base("/auth/oidc/callback", request),
        status_code=302,
    )


def _link_success_redirect(request: Request) -> RedirectResponse:
    """Redirect to the frontend link callback with success status."""
    return RedirectResponse(
        url=_with_frontend_base("/auth/oidc/link-callback?status=success", request),
        status_code=302,
    )


def _link_error_redirect(message: str, request: Request) -> RedirectResponse:
    """Redirect to the frontend link callback with an error message."""
    return RedirectResponse(
        url=_with_frontend_base(f"/auth/oidc/link-callback?error={quote_plus(message)}", request),
        status_code=302,
    )


def _callback_base_url() -> str:
    """Return the configured OIDC callback origin, or an empty string."""
    return (settings.oidc_callback_base_url or "").strip().rstrip("/")


def _is_valid_callback_base_url(base: str) -> bool:
    """A usable base is an absolute http(s) URL without a path of its own."""
    parts = urlparse(base)
    return parts.scheme in {"http", "https"} and bool(parts.netloc) and parts.path in {"", "/"}


def warn_about_invalid_oidc_callback_base_url() -> None:
    """Log a startup hint when ``OIDC_CALLBACK_BASE_URL`` cannot be used."""
    base = _callback_base_url()
    if base and not _is_valid_callback_base_url(base):
        logger.warning(
            "OIDC_CALLBACK_BASE_URL=%s is not an absolute http(s) URL such as "
            "https://books.example.com; OIDC callbacks fall back to the request host.",
            base,
        )


def _resolve_callback_redirect_uri(request: Request, route_name: str) -> str:
    """Resolve the callback redirect URI via the ASGI router.

    The ``proxy_headers_middleware`` in ``main.py`` already patches
    ``request.scope["scheme"]`` from ``X-Forwarded-Proto``, so
    ``url_for`` returns the correct scheme (``https``) behind a TLS
    termination proxy.

    ``OIDC_CALLBACK_BASE_URL`` replaces the public scheme and host when the
    backend sees a different origin than the browser, for example behind the
    Vite dev proxy, which rewrites the Host header to ``localhost``.
    """
    callback_url = request.url_for(route_name)
    base = _callback_base_url()
    if not base:
        return str(callback_url)
    if not _is_valid_callback_base_url(base):
        logger.warning(
            "Ignoring invalid OIDC_CALLBACK_BASE_URL=%s; using the request host", base
        )
        return str(callback_url)
    parts = urlparse(base)
    return urlunsplit((parts.scheme, parts.netloc, callback_url.path, "", ""))


@router.get("/config", response_model=OidcConfigRead)
def oidc_config() -> OidcConfigRead:
    """Return whether OIDC is enabled and the provider display info."""
    if not oidc_is_enabled():
        return OidcConfigRead(enabled=False)
    return OidcConfigRead(
        enabled=True,
        provider_id=settings.oidc_provider_id,
        provider_name=_provider_name(),
        auto_redirect=settings.oidc_auto_redirect and not settings.password_login_enabled,
    )


@router.get("/login")
async def oidc_login(request: Request):
    """Initiate the OIDC login flow by redirecting to the provider."""
    client = get_oidc_client()
    if not client:
        raise HTTPException(status_code=404, detail="OIDC is not enabled")

    redirect_uri = _resolve_callback_redirect_uri(request, "oidc_callback")
    try:
        return await client.authorize_redirect(request, redirect_uri)
    except Exception:
        logger.exception(
            "OIDC login redirect failed: provider=%s redirect_uri=%s",
            _provider_id(), redirect_uri,
        )
        return _frontend_warning_redirect(
            f"{_provider_name()} login is currently unavailable. "
            f"Please use email and password, then try again later.",
            request,
        )


@router.get("/callback", name="oidc_callback")
async def oidc_callback(
    request: Request,
    session: Session = Depends(get_session),
):
    """Handle the OIDC login callback from the provider.

    Looks up the OidcLink by provider_id + sub and starts a browser session
    for the linked user.
    """
    client = get_oidc_client()
    if not client:
        logger.warning("OIDC callback called while OIDC disabled")
        return _frontend_warning_redirect("OIDC is not enabled", request)

    try:
        token = await client.authorize_access_token(request)
    except Exception:
        state = request.query_params.get("state", "")
        logger.debug(
            "OIDC callback failed: host=%s scheme=%s cookies=%s state_in_session=%s",
            request.url.hostname,
            request.url.scheme,
            sorted(request.cookies.keys()),
            bool(state) and f"_state_{_provider_id()}_{state}" in request.session,
        )
        logger.exception("OIDC authorize_access_token failed during login callback")
        return _frontend_warning_redirect("OIDC login failed", request)

    userinfo = token.get("userinfo") or {}
    claims = dict(userinfo)
    oidc_sub = _identity_sub(claims)
    if not oidc_sub:
        logger.warning("OIDC callback missing sub claim: token_keys=%s", list(token.keys()))
        return _frontend_warning_redirect("OIDC response is missing subject", request)

    claims, userinfo_failed = await _augment_claims_from_userinfo(client, token, claims)

    link = session.exec(
        select(OidcLink).where(
            OidcLink.provider_id == _provider_id(),
            OidcLink.oidc_sub == oidc_sub,
        )
    ).first()
    if link:
        user = session.get(User, link.user_id)
        if not user:
            logger.error("OIDC link points to missing user: link_id=%s user_id=%s", link.id, link.user_id)
            return _frontend_warning_redirect("Linked user account no longer exists", request)
        _sync_role_from_groups(session, user, claims, userinfo_failed=userinfo_failed)
    else:
        user, rejection = _resolve_linked_or_provisioned_user(
            session, oidc_sub, claims, userinfo_failed=userinfo_failed
        )
        if user is None:
            if rejection is not None:
                logger.info(
                    "OIDC login rejected during provisioning check: provider=%s sub=%s",
                    _provider_id(),
                    oidc_sub,
                )
                return _frontend_warning_redirect(rejection, request)
            logger.info(
                "OIDC login rejected because account not linked: provider=%s sub=%s",
                _provider_id(), oidc_sub,
            )
            return _frontend_warning_redirect(
                f"Your {_provider_name()} account is not linked. "
                f"Please log in with email and password first, then link it in your profile.",
                request,
            )
    assert user.id is not None

    try:
        # The pending auto-link row can also collide during autoflush inside
        # the avatar sync, so both statements run under the same guard.
        replaced = await _sync_oidc_avatar(session, user, claims.get("picture"))
        session.commit()
    except IntegrityError:
        # A concurrent request linked this sub or this user's account in the
        # meantime (OidcLink.oidc_sub / user_id uniqueness). Roll the pending
        # auto-link back and show a friendly error instead of a 500.
        session.rollback()
        logger.warning(
            "OIDC login callback rolled back on a link uniqueness conflict: provider=%s sub=%s",
            _provider_id(),
            oidc_sub,
        )
        return _frontend_warning_redirect(
            "Your single sign-on sign-in could not be completed because this "
            "account is already linked elsewhere. Please try again.",
            request,
        )
    if replaced:
        delete_avatar_file(replaced, settings.avatars_dir)

    start_browser_session(request, user.id, user.credentials_version)
    return _frontend_success_redirect(request)


@router.get("/link-status", response_model=OidcLinkRead)
def oidc_link_status(
    current_user: User = Depends(require_user),
    session: Session = Depends(get_session),
) -> OidcLinkRead:
    """Return the OIDC link status for the current user.

    ``can_unlink`` and ``unlink_blocked_reason`` tell the profile page whether
    the unlink action would lock the user out, so it can disable the button
    before the user ever clicks it instead of showing a rejected request.
    """
    block_reason = oidc_unlink_block_reason(current_user)
    can_unlink = block_reason is None

    if not oidc_is_enabled():
        return OidcLinkRead(linked=False, can_unlink=can_unlink, unlink_blocked_reason=block_reason)

    link = session.exec(select(OidcLink).where(OidcLink.user_id == current_user.id)).first()
    if not link:
        return OidcLinkRead(
            linked=False,
            provider_name=_provider_name(),
            can_unlink=can_unlink,
            unlink_blocked_reason=block_reason,
        )

    return OidcLinkRead(
        linked=True,
        provider_name=_provider_name(),
        oidc_email=link.oidc_email,
        oidc_name=link.oidc_name,
        can_unlink=can_unlink,
        unlink_blocked_reason=block_reason,
    )


@router.post("/link")
async def oidc_link_start(
    request: Request,
    current_user: User = Depends(require_user),
) -> dict:
    """Start the OIDC account-linking flow by storing the user_id in the session."""
    if not oidc_is_enabled():
        raise HTTPException(status_code=404, detail="OIDC is not enabled")

    request.session["oidc_link_user_id"] = current_user.id
    return {"redirect_url": "/api/oidc/link/authorize"}


@router.get("/link/authorize")
async def oidc_link_authorize(request: Request):
    """Redirect to the OIDC provider to authorize account linking."""
    client = get_oidc_client()
    if not client:
        raise HTTPException(status_code=404, detail="OIDC is not enabled")

    if not request.session.get("oidc_link_user_id"):
        logger.warning("OIDC link authorize called without link session")
        return _link_error_redirect("Missing link session. Please start linking again.", request)

    redirect_uri = _resolve_callback_redirect_uri(request, "oidc_link_callback")
    try:
        return await client.authorize_redirect(request, redirect_uri)
    except Exception:
        logger.exception(
            "OIDC link authorize redirect failed: provider=%s redirect_uri=%s",
            _provider_id(), redirect_uri,
        )
        return _link_error_redirect(
            "OIDC provider is currently unavailable. Please try again later.",
            request,
        )


@router.get("/link-callback", name="oidc_link_callback")
async def oidc_link_callback(
    request: Request,
    session: Session = Depends(get_session),
):
    """Complete the OIDC account-linking flow.

    Creates or updates the OidcLink record for the current user.
    """
    client = get_oidc_client()
    if not client:
        logger.warning("OIDC link callback called while OIDC disabled")
        return _link_error_redirect("OIDC is not enabled", request)

    user_id = request.session.pop("oidc_link_user_id", None)
    if not user_id:
        logger.warning("OIDC link callback missing link session")
        return _link_error_redirect("Missing link session. Please start linking again.", request)

    try:
        token = await client.authorize_access_token(request)
    except Exception:
        logger.exception("OIDC authorize_access_token failed during link callback")
        return _link_error_redirect("OIDC linking failed", request)

    userinfo = token.get("userinfo") or {}
    claims = dict(userinfo)
    # Identity comes from the validated ID token claims only, resolved before
    # any userinfo fallback (same order as the login callback).
    oidc_sub = _identity_sub(claims)
    if not oidc_sub:
        logger.warning("OIDC link callback missing sub claim: token_keys=%s", list(token.keys()))
        return _link_error_redirect("OIDC response is missing subject", request)

    claims, _userinfo_failed = await _augment_claims_from_userinfo(client, token, claims)

    existing_by_sub = session.exec(
        select(OidcLink).where(
            OidcLink.provider_id == _provider_id(),
            OidcLink.oidc_sub == oidc_sub,
        )
    ).first()
    if existing_by_sub and existing_by_sub.user_id != user_id:
        logger.warning(
            "OIDC link conflict: provider=%s sub=%s existing_user_id=%s requested_user_id=%s",
            _provider_id(), oidc_sub, existing_by_sub.user_id, user_id,
        )
        return _link_error_redirect("This OIDC account is already linked to another user", request)

    existing_link = session.exec(select(OidcLink).where(OidcLink.user_id == user_id)).first()
    email = _extract_email(claims)
    display_name = derive_display_name(
        claims,
        name_claim=settings.oidc_claim_name,
        given_claim=settings.oidc_claim_given_name,
        family_claim=settings.oidc_claim_family_name,
    )
    if existing_link:
        existing_link.provider_id = _provider_id()
        existing_link.oidc_sub = oidc_sub
        existing_link.oidc_email = email
        existing_link.oidc_name = display_name
        existing_link.linked_at = utcnow()
        session.add(existing_link)
    else:
        session.add(
            OidcLink(
                user_id=user_id,
                provider_id=_provider_id(),
                oidc_sub=oidc_sub,
                oidc_email=email,
                oidc_name=display_name,
            )
        )

    linked_user = session.get(User, user_id)
    replaced = None
    try:
        # The pending link insert can collide during autoflush inside the
        # avatar sync, so both statements run under the same guard.
        if linked_user is not None:
            replaced = await _sync_oidc_avatar(
                session,
                linked_user,
                claims.get("picture"),
                force_cache=True,
            )
        session.commit()
    except IntegrityError:
        # A concurrent request linked this sub or this account in the
        # meantime (OidcLink.oidc_sub / user_id uniqueness). Roll back and
        # show a friendly link error instead of a 500.
        session.rollback()
        logger.warning(
            "OIDC link callback rolled back on a link uniqueness conflict: provider=%s user_id=%s",
            _provider_id(),
            user_id,
        )
        return _link_error_redirect(
            "This account or OIDC identity was just linked by another request. "
            "Please start linking again.",
            request,
        )
    if replaced:
        delete_avatar_file(replaced, settings.avatars_dir)
    return _link_success_redirect(request)


@router.delete("/unlink", status_code=204)
def oidc_unlink(
    current_user: User = Depends(require_user),
    session: Session = Depends(get_session),
) -> None:
    """Unlink the OIDC account from the current user."""
    assert current_user.id is not None
    link = session.exec(select(OidcLink).where(OidcLink.user_id == current_user.id)).first()
    if link:
        reason = oidc_unlink_block_reason(current_user)
        if reason is not None:
            logger.warning(
                "OIDC unlink refused to avoid a lockout: reason=%s user_id=%s",
                reason,
                current_user.id,
            )
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=UNLINK_BLOCK_MESSAGES[reason],
            )
        session.delete(link)

    oidc_image = get_user_image(session, current_user.id, VARIANT_OIDC)
    removed_filename = oidc_image.filename if oidc_image is not None else None
    if oidc_image is not None:
        session.delete(oidc_image)

    if current_user.avatar_source == AvatarSource.oidc:
        upload = get_user_image(session, current_user.id, VARIANT_UPLOAD)
        current_user.avatar_source = (
            AvatarSource.upload
            if image_has_file(upload, settings.avatars_dir)
            else AvatarSource.animal
        )
        current_user.updated_at = utcnow()
        session.add(current_user)

    session.commit()
    if removed_filename:
        delete_avatar_file(removed_filename, settings.avatars_dir)
