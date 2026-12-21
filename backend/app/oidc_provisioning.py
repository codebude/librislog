"""Pure helpers for OIDC JIT provisioning, claim handling, and group role mapping.

This module deliberately does not import ``app.config`` so that the settings
validators in ``app.config`` can reuse the parsers here without an import
cycle. All functions take explicit values and never read global state.
"""

import re
from typing import Any

USER_ROLE_ADMIN = "admin"
USER_ROLE_USER = "user"
VALID_USER_ROLES = frozenset({USER_ROLE_ADMIN, USER_ROLE_USER})

MAX_NAME_FIELD_LENGTH = 100

_DOMAIN_RE = re.compile(r"^[a-z0-9._-]+$")
_WHITESPACE_RE = re.compile(r"\s+")


def parse_group_role_mapping(raw: str) -> dict[str, str]:
    """Parse ``OIDC_GROUP_ROLE_MAPPING`` into a ``{group: role}`` dict.

    Accepts comma-separated ``group:role`` pairs. The role is the part after
    the final colon, so hierarchical group names that contain colons work
    (``app:admins:admin`` maps the group ``app:admins`` to role ``admin``).
    Roles are restricted to ``admin`` and ``user``, and each group may appear
    only once. Raises ``ValueError`` with the offending pair for malformed or
    duplicated entries so misconfiguration aborts startup.
    """
    mapping: dict[str, str] = {}
    for entry in (raw or "").split(","):
        if not entry.strip():
            continue
        if ":" not in entry:
            raise ValueError(
                f"OIDC_GROUP_ROLE_MAPPING entry {entry.strip()!r} must use group:role format"
            )
        group, role = entry.rsplit(":", 1)
        group = group.strip()
        role = role.strip().lower()
        if not group:
            raise ValueError(f"OIDC_GROUP_ROLE_MAPPING entry {entry.strip()!r} has an empty group name")
        if role not in VALID_USER_ROLES:
            raise ValueError(
                f"OIDC_GROUP_ROLE_MAPPING entry {entry.strip()!r} maps to unknown role "
                f"{role.strip()!r}; allowed roles are 'admin' and 'user'"
            )
        if group in mapping:
            raise ValueError(
                f"OIDC_GROUP_ROLE_MAPPING maps group {group!r} more than once "
                f"({mapping[group]!r} and {role!r}); each group may have exactly one role"
            )
        mapping[group] = role
    return mapping


def parse_allowed_email_domains(raw: str) -> frozenset[str]:
    """Parse ``OIDC_ALLOWED_EMAIL_DOMAINS`` into a lowercase domain set.

    Raises ``ValueError`` for tokens that cannot be a bare domain.
    """
    domains: set[str] = set()
    for entry in (raw or "").split(","):
        if not entry.strip():
            continue
        domain = entry.strip().lower()
        if "@" in domain or _WHITESPACE_RE.search(domain):
            raise ValueError(
                f"OIDC_ALLOWED_EMAIL_DOMAINS entry {entry.strip()!r} is not a bare domain name"
            )
        if not _DOMAIN_RE.match(domain):
            raise ValueError(
                f"OIDC_ALLOWED_EMAIL_DOMAINS entry {entry.strip()!r} contains characters "
                "that cannot appear in a domain name"
            )
        domains.add(domain)
    return frozenset(domains)


def email_domain_allowed(email: str, allowed_domains: frozenset[str]) -> bool:
    """Return True when the email's domain matches an allowed domain exactly.

    An empty allow-list means no restriction. Matching is on the full domain
    after the last ``@`` (lowercased), never on a suffix, so
    ``evil-example.com`` never matches an allow-list entry ``example.com``.
    """
    if not allowed_domains:
        return True
    if "@" not in email:
        return False
    domain = email.rsplit("@", 1)[-1].strip().lower()
    return domain in allowed_domains


def normalize_groups(value: Any) -> list[str]:
    """Normalize a raw group claim value into a list of non-empty strings.

    Only a genuine list is accepted; every other value (missing, string,
    dict, number) yields an empty list so malformed claims never grant
    privileges. Non-string and blank list members are dropped.
    """
    if not isinstance(value, list):
        return []
    groups: list[str] = []
    for item in value:
        if isinstance(item, str):
            cleaned = item.strip()
            if cleaned and cleaned not in groups:
                groups.append(cleaned)
    return groups


def resolve_group_role(
    groups: list[str],
    group_role_mapping: dict[str, str],
    default_role: str,
) -> str:
    """Resolve the LibrisLog role for a set of OIDC groups.

    A group mapped to ``admin`` wins over everything, then any group mapped to
    ``user``, then the configured default role. Unmapped groups grant nothing.
    """
    if USER_ROLE_ADMIN in group_role_mapping.values():
        admin_groups = {group for group, role in group_role_mapping.items() if role == USER_ROLE_ADMIN}
        if admin_groups.intersection(groups):
            return USER_ROLE_ADMIN
    if USER_ROLE_USER in group_role_mapping.values():
        user_groups = {group for group, role in group_role_mapping.items() if role == USER_ROLE_USER}
        if user_groups.intersection(groups):
            return USER_ROLE_USER
    return default_role


def _clean_text(value: Any) -> str:
    """Return a claim value as a single-line string capped for name columns."""
    if not isinstance(value, str):
        return ""
    cleaned = _WHITESPACE_RE.sub(" ", value).strip()
    return cleaned[:MAX_NAME_FIELD_LENGTH]


def derive_user_names(
    claims: dict[str, Any],
    *,
    name_claim: str,
    given_claim: str,
    family_claim: str,
    username_claim: str,
    email: str | None,
) -> tuple[str, str]:
    """Derive ``(firstname, lastname)`` for a JIT-provisioned user.

    Preference order: given/family name claims, then the name claim split on
    the first space, then the username claim as firstname, then the email
    local part. Never returns empty strings for the first name.
    """
    given = _clean_text(claims.get(given_claim))
    family = _clean_text(claims.get(family_claim))
    if given or family:
        # A family-name-only provider gets the family name as firstname and an
        # empty lastname, instead of duplicating it across both fields.
        return (given or family, family if given else "")

    name = _clean_text(claims.get(name_claim))
    if name:
        first, _, rest = name.partition(" ")
        return (first, rest.strip())

    username = _clean_text(claims.get(username_claim))
    if username:
        return (username, "")

    if email and "@" in email:
        local = email.split("@", 1)[0].strip()
        if local:
            return (local[:MAX_NAME_FIELD_LENGTH], "")

    return ("User", "")


def derive_display_name(
    claims: dict[str, Any],
    *,
    name_claim: str,
    given_claim: str,
    family_claim: str,
) -> str | None:
    """Return the best display name for ``OidcLink.oidc_name``, if any."""
    name = _clean_text(claims.get(name_claim))
    if name:
        return name
    parts = [_clean_text(claims.get(given_claim)), _clean_text(claims.get(family_claim))]
    joined = " ".join(part for part in parts if part)
    return joined or None
