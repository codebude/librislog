"""Tests for the ORM enum-column guards in app.models.

Every guarded column is plain ``VARCHAR`` in the schema, so nothing in the database
rejects an unreadable value. Issue #156 reached that hole through the data hygiene
batch endpoint; these tests pin the ``sqlalchemy.orm.validates`` hooks that close it
on the model itself.

The cases are read out of ``ENUM_MODEL_COLUMNS``, not written out here. They used to
be written out, and that was the coverage hole: an entry added to the map without a
matching ``@validates`` hook on its model was simply absent from the local list, so
the guarded columns stayed green while the new column sat unguarded. Resolved from
the map instead, every entry gets the cases below, and an entry whose model has no
hook accepts the rejected value and fails
``test_guarded_column_rejects_a_value_its_enum_cannot_name``.

A second test reads the mapped schema rather than the map, so an enum backed column
that is in neither ``ENUM_MODEL_COLUMNS`` nor the recorded list of known gaps below is
named by a failing test rather than by a reviewer. The guarded set is exactly that
map, so its length is the number a document should quote.
"""

from enum import Enum
from itertools import count
from typing import cast

import pytest
import sqlalchemy as sa
from sqlmodel import Session, SQLModel

from app.models import (
    AcquisitionStatus,
    AvatarSource,
    Book,
    ENUM_MODEL_COLUMNS,
    Medium,
    PublicProfileAudience,
    PublicProfileLink,
    ReadingSession,
    ReadingStatus,
    User,
    UserRole,
)


def _model_by_table() -> dict[str, type[SQLModel]]:
    """Every mapped SQLModel class, keyed by the name of the table it maps."""
    models: dict[str, type[SQLModel]] = {}
    for candidate in SQLModel.__subclasses__():
        table = getattr(candidate, "__table__", None)
        if table is not None:
            models[table.name] = cast(type[SQLModel], candidate)
    return models


_MODEL_BY_TABLE: dict[str, type[SQLModel]] = _model_by_table()

#: The models the guard map can name: a closed union rather than ``type[SQLModel]``,
#: so the rows below keep their own fields to a type checker instead of arriving as
#: an opaque ``SQLModel``.
GuardedModel = type[Book] | type[User] | type[PublicProfileLink] | type[ReadingSession]
GuardedRow = Book | User | PublicProfileLink | ReadingSession


def _guarded_columns() -> list[tuple[GuardedModel, str, type[Enum]]]:
    """One case per entry of ``ENUM_MODEL_COLUMNS``, resolved from the key itself.

    The table half of a key becomes the mapped class and the column half has to be a
    column of that table typed with the enum the map names, so a stale key, a key
    that names no column, and a key whose enum disagrees with the column all fail
    here, at collection, before any behaviour is asserted.
    """
    cases: list[tuple[GuardedModel, str, type[Enum]]] = []
    for key, enum_cls in ENUM_MODEL_COLUMNS.items():
        table_name, separator, column_name = key.partition(".")
        assert separator, f"key {key!r} is not '<table>.<column>'"
        assert table_name in _MODEL_BY_TABLE, f"key {key!r} names no mapped table"
        table = getattr(_MODEL_BY_TABLE[table_name], "__table__")
        column = table.columns.get(column_name)
        assert column is not None, f"key {key!r} names no column of {table_name}"
        assert column.type.enum_class is enum_cls, (
            f"key {key!r} guards {enum_cls.__name__} but its column is typed "
            f"{getattr(column.type.enum_class, '__name__', column.type)}"
        )
        cases.append(
            (cast(GuardedModel, _MODEL_BY_TABLE[table_name]), column_name, enum_cls)
        )
    return cases


# The parametrized cases for every test below: the model, the attribute, and the
# enum its column stores.
GUARDED_COLUMNS: list[tuple[GuardedModel, str, type[Enum]]] = _guarded_columns()

#: Enum-backed columns that ``ENUM_MODEL_COLUMNS`` does not guard, recorded so that a
#: new one cannot arrive unlisted. The plan-91 review closed the last of the gaps
#: found on this branch, ``reading_session.status``, so this set is empty and
#: ``test_every_enum_backed_column_is_guarded_or_recorded_as_a_gap`` is what keeps it
#: that way: it reads the mapped schema, not this set or the map, so a new enum backed
#: column fails it until someone guards the column or records the hole here on
#: purpose. Adding a name here is a decision about the model layer, a way to record a
#: known hole rather than a way to get that test to pass.
UNGUARDED_ENUM_COLUMNS: set[str] = set()

_row_counter = count()


def _new_row(model: GuardedModel, user_id: int, book_id: int) -> GuardedRow:
    """Build one unsaved row of the guarded model with an existing owner."""
    if model is Book:
        return Book(title=f"Guard {next(_row_counter)}", user_id=user_id)
    if model is PublicProfileLink:
        serial = next(_row_counter)
        return PublicProfileLink(
            user_id=user_id,
            name=f"Guard {serial}",
            token_prefix=f"guard{serial}",
            token_hash=f"guard-hash-{serial}",
        )
    if model is ReadingSession:
        # ``status`` has no column default, so a row of this model starts at a
        # member and the cases below assign over it.
        return ReadingSession(
            book_id=book_id,
            user_id=user_id,
            status=ReadingStatus.want_to_read,
        )
    return User(
        firstname="Guard",
        lastname="Case",
        email=f"guard{next(_row_counter)}@example.com",
        hashed_password="not-a-password",
    )


def _rejected_values(enum_cls: type[Enum]) -> list[object]:
    """Shapes the column must refuse, including lenient spellings.

    ``Medium("EBOOK")`` resolves through the enum's own lookup, but SQLModel keeps
    the object that was assigned rather than the value the guard returned, so such
    a spelling would still be written verbatim and poison the row. The guard
    therefore matches names and values exactly. The first member's upper-cased
    name is that lenient spelling for every one of these enums.
    """
    first = next(iter(enum_cls))
    lenient = first.name.upper()
    names = {member.name for member in enum_cls}
    values = {member.value for member in enum_cls}
    if lenient in names or lenient in values:
        lenient = f"not_{first.name}"
    return ["Stupid-value", "", "   ", lenient, 350, True, ["read"]]


def _accepted_spellings(enum_cls: type[Enum]) -> list[tuple[object, str]]:
    """Every accepted spelling paired with the enum name it must store."""
    spellings: list[tuple[object, str]] = []
    for member in enum_cls:
        for spelling in (member, member.name, member.value):
            spellings.append((spelling, member.name))
    return spellings


def _construct_with(
    model: GuardedModel, owner_id: int, book_id: int, attribute: str, value: str
) -> GuardedRow:
    """Call ``model``'s constructor the way a guarded assignment would arrive.

    ``value`` is the rejected spelling, and a string is the only shape that reaches
    a constructor here: the other rejected shapes are asserted on assignment.
    """
    if model is Book:
        return Book(title="Poison", user_id=owner_id, **{attribute: value})
    if model is PublicProfileLink:
        return PublicProfileLink(
            user_id=owner_id,
            name="Poison",
            token_prefix="poison",
            token_hash="poison-hash",
            **{attribute: value},
        )
    if model is ReadingSession:
        return ReadingSession(book_id=book_id, user_id=owner_id, **{attribute: value})
    return User(
        firstname="Poison",
        lastname="Case",
        email="poison@example.com",
        hashed_password="x",
        **{attribute: value},
    )


def _stored_value(session: Session, row: GuardedRow, column: str) -> object:
    """What the column actually holds for a persisted row.

    Read through the session's connection rather than the model: a model read
    would hand back the ``Enum`` result processor's member, which is exactly what
    a poisoned value never becomes.
    """
    assert row.id is not None
    return session.connection().execute(
        sa.text(f"SELECT {column} FROM {row.__tablename__} WHERE id = :row_id"),
        {"row_id": row.id},
    ).scalar()


def _row_count(session: Session, table: str) -> object:
    """How many rows a table holds."""
    return session.connection().execute(sa.text(f"SELECT COUNT(*) FROM {table}")).scalar()


@pytest.fixture()
def owner_id(session: Session) -> int:
    """A user id the rows of the guarded models can point at."""
    owner = User(
        firstname="Owner", lastname="Row", email="owner@example.com", hashed_password="x"
    )
    session.add(owner)
    session.commit()
    assert owner.id is not None
    return owner.id


@pytest.fixture()
def book_id(session: Session, owner_id: int) -> int:
    """A book id a ``ReadingSession`` row can point at."""
    book = Book(title="Guarded Owner", user_id=owner_id)
    session.add(book)
    session.commit()
    assert book.id is not None
    return book.id


def test_the_cases_are_the_guard_map() -> None:
    """Derivation check: the cases below are exactly ``ENUM_MODEL_COLUMNS``.

    Without this one, ``_guarded_columns`` could drop an entry and every other test
    in the file would go on passing over the remaining columns.
    """
    assert {
        f"{model.__tablename__}.{attribute}" for model, attribute, _ in GUARDED_COLUMNS
    } == set(ENUM_MODEL_COLUMNS)


def test_every_enum_backed_column_is_guarded_or_recorded_as_a_gap() -> None:
    """No enum column may sit outside both the guard map and the recorded gaps.

    Why this exists: ``ENUM_MODEL_COLUMNS`` is hand written, so a model that grows an
    enum column simply never appears in it and nothing notices until a write path
    stores a value the ORM cannot read back. This reads the mapped schema instead, so
    the next ``public_profile_link.audience`` is named by a failing test rather than
    by a reviewer.
    """
    enum_columns = {
        f"{table.name}.{column.key}"
        for table in SQLModel.metadata.tables.values()
        for column in table.columns
        if isinstance(column.type, sa.Enum) and column.type.enum_class is not None
    }

    unguarded = enum_columns - set(ENUM_MODEL_COLUMNS)
    assert unguarded == UNGUARDED_ENUM_COLUMNS, (
        f"enum-backed columns that are neither guarded nor recorded: "
        f"{sorted(unguarded - UNGUARDED_ENUM_COLUMNS)}; recorded gaps that are now "
        f"guarded and should be removed from the record: "
        f"{sorted(UNGUARDED_ENUM_COLUMNS - unguarded)}"
    )


@pytest.mark.parametrize("model,attribute,enum_cls", GUARDED_COLUMNS)
def test_guarded_column_rejects_a_value_its_enum_cannot_name(
    session: Session,
    owner_id: int,
    book_id: int,
    model: GuardedModel,
    attribute: str,
    enum_cls: type[Enum],
) -> None:
    row = _new_row(model, owner_id, book_id)
    session.add(row)
    session.commit()

    for bad in _rejected_values(enum_cls):
        with pytest.raises(ValueError) as excinfo:
            setattr(row, attribute, bad)
        assert f"{row.__tablename__}.{attribute} must be one of:" in str(excinfo.value)


@pytest.mark.parametrize("model,attribute,enum_cls", GUARDED_COLUMNS)
def test_guarded_column_names_the_column_and_its_accepted_values(
    session: Session,
    owner_id: int,
    book_id: int,
    model: GuardedModel,
    attribute: str,
    enum_cls: type[Enum],
) -> None:
    row = _new_row(model, owner_id, book_id)
    session.add(row)
    session.commit()

    with pytest.raises(ValueError) as excinfo:
        setattr(row, attribute, "Stupid-value")

    expected = f"{row.__tablename__}.{attribute} must be one of: " + ", ".join(
        str(member.value) for member in enum_cls
    )
    assert str(excinfo.value) == expected


@pytest.mark.parametrize("model,attribute,enum_cls", GUARDED_COLUMNS)
def test_guarded_column_stores_an_accepted_value_as_the_enum_name(
    session: Session,
    owner_id: int,
    book_id: int,
    model: GuardedModel,
    attribute: str,
    enum_cls: type[Enum],
) -> None:
    row = _new_row(model, owner_id, book_id)
    session.add(row)
    session.commit()

    for spelling, stored_name in _accepted_spellings(enum_cls):
        setattr(row, attribute, spelling)
        session.commit()

        stored = _stored_value(session, row, attribute)
        assert stored == stored_name, f"{spelling!r} reached the column as {stored!r}"

        # Reading the row back is the point of storing a name: the value comes off
        # the column as the enum member, never as a LookupError.
        session.expire_all()
        reloaded = session.get(model, row.id)
        assert reloaded is not None
        assert getattr(reloaded, attribute) is enum_cls(stored_name)


@pytest.mark.parametrize("model,attribute,enum_cls", GUARDED_COLUMNS)
def test_guarded_column_keeps_its_value_when_the_assignment_is_refused(
    session: Session,
    owner_id: int,
    book_id: int,
    model: GuardedModel,
    attribute: str,
    enum_cls: type[Enum],
) -> None:
    """A refused assignment leaves the stored name alone."""
    first = next(iter(enum_cls))
    row = _new_row(model, owner_id, book_id)
    setattr(row, attribute, first)
    session.add(row)
    session.commit()

    with pytest.raises(ValueError):
        setattr(row, attribute, "Stupid-value")
    session.commit()

    assert _stored_value(session, row, attribute) == first.name


@pytest.mark.parametrize("model,attribute,enum_cls", GUARDED_COLUMNS)
def test_constructing_a_row_with_a_rejected_value_raises(
    session: Session,
    owner_id: int,
    book_id: int,
    model: GuardedModel,
    attribute: str,
    enum_cls: type[Enum],
) -> None:
    """The guard covers the constructor, so a bad value is never even staged."""
    # The table name comes from a throwaway row because that is how the other
    # guards name their column, and counting the table is what proves the refused
    # constructor never staged anything.
    table = _new_row(model, owner_id, book_id).__tablename__
    before = _row_count(session, table)

    with pytest.raises(ValueError) as excinfo:
        _construct_with(model, owner_id, book_id, attribute, "Stupid-value")

    assert f"{table}.{attribute} must be one of:" in str(excinfo.value)
    session.commit()
    assert _row_count(session, table) == before


def test_medium_still_stores_a_member_by_name_and_clears_to_null(
    session: Session, owner_id: int
) -> None:
    """Enum members and the nullable null pass through untouched."""
    book = Book(title="Member", user_id=owner_id, medium=Medium.audiobook)
    session.add(book)
    session.commit()

    assert book.medium is Medium.audiobook
    assert _stored_value(session, book, "medium") == "audiobook"

    book.medium = None
    session.commit()
    assert book.medium is None
    assert _stored_value(session, book, "medium") is None


def test_default_construction_is_unchanged(session: Session, owner_id: int) -> None:
    """Guarding the columns must not change what a model defaults to."""
    book = Book(title="Defaults", user_id=owner_id)
    user = User(
        firstname="Default", lastname="Case", email="defaults@example.com", hashed_password="x"
    )
    link = PublicProfileLink(
        user_id=owner_id, name="Defaults", token_prefix="defaults", token_hash="defaults-hash"
    )

    assert book.reading_status is ReadingStatus.want_to_read
    assert book.acquisition_status is AcquisitionStatus.owned
    assert book.medium is None
    assert user.role is UserRole.user
    assert user.avatar_source is AvatarSource.animal
    assert link.audience is PublicProfileAudience.public

    session.add_all([book, user, link])
    session.commit()

    assert _stored_value(session, book, "reading_status") == "want_to_read"
    assert _stored_value(session, book, "acquisition_status") == "owned"
    assert _stored_value(session, book, "medium") is None
    assert _stored_value(session, user, "role") == "user"
    assert _stored_value(session, user, "avatar_source") == "animal"
    assert _stored_value(session, link, "audience") == "public"
