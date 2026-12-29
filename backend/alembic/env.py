"""Alembic migration environment configuration.

Imports SQLModel metadata and all table models so Alembic can autogenerate
migrations. The database URL comes from app settings to keep a single source of
truth, behind two explicit overrides that exist so a run can be pointed somewhere
else without editing that configuration; see the precedence note below.
"""

from logging.config import fileConfig
import os

from sqlalchemy import engine_from_config
from sqlalchemy import pool
from alembic import context

# this is the Alembic Config object, which provides
# access to the values within the .ini file in use.
config = context.config

# Interpret the config file for Python logging.
# This line sets up loggers basically.
# disable_existing_loggers=False is deliberate: the default sets disabled=True on
# every logger that already exists when alembic is invoked. A plain `alembic
# upgrade head` process has none worth keeping, but this module also runs inside
# the server, because app.services.backup_restore drives alembic after a
# database restore. There the app.* loggers all exist, so the default silenced
# application logging for the rest of the process' life (and, in a pytest
# session, for whichever test files happened to run afterwards). Migration
# output itself is unaffected: alembic's own loggers are configured by the ini.
if config.config_file_name is not None:
    fileConfig(config.config_file_name, disable_existing_loggers=False)

# Import SQLModel metadata and all models so Alembic can autogenerate migrations.
from sqlmodel import SQLModel  # noqa: E402
import app.models  # noqa: E402, F401 — ensures all table models are registered

target_metadata = SQLModel.metadata

from app.config import settings  # noqa: E402

# Override sqlalchemy.url so there is a single source of truth for where a
# migration run talks, with one deliberate exception: an explicit override wins.
#
# Precedence, highest first:
#   1. alembic's ``-x url=...`` context argument, scoped to one invocation;
#   2. the ``ALEMBIC_DATABASE_URL`` environment variable, for a shell or CI job
#      that must send alembic somewhere else without disturbing ``DATABASE_URL``,
#      which the application itself reads;
#   3. ``settings.database_url``, which is what normal operation uses.
#
# The exception exists because step 3 alone is a trap. Without a way in that beats
# the application's own configuration, a run that looks like it targets a scratch
# file migrates whatever ``settings.database_url`` happens to name, and outside
# pytest that is ``backend/.env``, the developer's own library. A SQLite database in
# WAL mode does not even report it: the main file's mtime stays put when only
# ``alembic_version`` changes. So the fallback has to stay visible here, and normal
# operation has to be provably unaffected: ``backend/entrypoint.sh`` runs a plain
# ``alembic upgrade head`` and ``app.services.backup_restore`` drives alembic
# in-process from a ``Config`` built in code. Neither passes ``-x`` nor sets
# ``ALEMBIC_DATABASE_URL``, so both take step 3 exactly as they did before this
# override existed.
#
# And the reason the environment channel is not a deployment knob: it is
# process-wide, while this module is imported by the server's own alembic runs.
# ``app.services.backup_restore`` calls ``command.stamp`` and ``command.upgrade``
# in process after a restore, and both resolve their URL here. A server that had
# ``ALEMBIC_DATABASE_URL`` in its environment would therefore stamp and migrate the
# database the variable names while its repair engine and every request handler use
# ``settings.database_url``, so one restore would move the version row of one
# database and heal another. Nothing sets the variable today, and
# ``backend/entrypoint.sh`` passes neither ``-x`` nor it. Treat it as what it is
# for: one shell, one alembic command, gone when the command ends. For a single
# invocation that has to be pointed elsewhere, ``-x url=`` is the scoped channel.
_URL_OVERRIDE_ENV_VAR = "ALEMBIC_DATABASE_URL"


def _url_x_argument() -> str | None:
    """This invocation's ``-x url=...`` argument, or None when it passed none.

    Read off ``config.cmd_opts`` because that is what
    ``EnvironmentContext.get_x_argument`` itself reads. Going through the object
    already bound above keeps this working at module scope, where the context proxy
    is a detail of how alembic happens to run this script.
    """
    cmd_opts = getattr(config, "cmd_opts", None)
    for entry in getattr(cmd_opts, "x", None) or []:
        key, separator, value = entry.partition("=")
        if separator and key == "url":
            return value or None
    return None


def _resolve_database_url() -> str:
    """The database this migration run will talk to, by the precedence above."""
    override = _url_x_argument() or os.environ.get(_URL_OVERRIDE_ENV_VAR)
    if override:
        return override
    return settings.database_url


config.set_main_option("sqlalchemy.url", _resolve_database_url())


def run_migrations_offline() -> None:
    """Run migrations in 'offline' mode.

    Offline mode generates SQL scripts without connecting to a database.
    This is useful for code review or when the database is not reachable.
    """
    url = config.get_main_option("sqlalchemy.url")
    context.configure(
        url=url,
        target_metadata=target_metadata,
        literal_binds=True,
        dialect_opts={"paramstyle": "named"},
    )

    with context.begin_transaction():
        context.run_migrations()


def run_migrations_online() -> None:
    """Run migrations in 'online' mode.

    Online mode connects directly to the database and executes migrations
    against the live schema.
    """
    connectable = engine_from_config(
        config.get_section(config.config_ini_section, {}),
        prefix="sqlalchemy.",
        poolclass=pool.NullPool,
    )

    with connectable.connect() as connection:
        context.configure(
            connection=connection,
            target_metadata=target_metadata,
        )

        with context.begin_transaction():
            context.run_migrations()


if context.is_offline_mode():
    run_migrations_offline()
else:
    run_migrations_online()
