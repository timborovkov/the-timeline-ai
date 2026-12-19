# Upgrade Compose PostgreSQL to 19

Use this procedure for the default Docker Compose database with PostgreSQL 16
or 18 data. Railway and customized production databases require their own
rehearsed migration, backup, write freeze, validation, and cutover plan.

PostgreSQL 19 stores its cluster at `/var/lib/postgresql/19/docker`. The
default Compose volume remains `postgres_data`, and a Compose project already
migrated to 18 may use `postgres18_data`. The new image detects an older
cluster and refuses to start. **Do not delete the source volume, move its
files into a 19 directory, or run `docker compose down -v`.** PostgreSQL
major versions cannot share a cluster's on-disk files.

A fresh checkout with an empty volume needs no migration: use the normal setup
instructions. For an existing database, dump/restore into the separate
`postgres19_data` volume. Changing `POSTGRES_DATA_VOLUME` alone creates an empty
database; it is not a migration.

## 1. Freeze writes and identify the source

Rehearse these steps on a copy first if the data is irreplaceable. Stop host-run
`bun run dev`, workers, scheduled scripts, and any other database clients.
Pause external intake or ensure incoming events are durably queued for replay.
Keep them stopped through validation. In the repository root:

```bash
docker compose --profile app stop web worker postgres
docker volume ls --filter label=com.docker.compose.project=timeline
```

Use the same Compose project for every command. Substitute your project name
for `timeline` in the volume filter if you use a different name. Check the
effective `POSTGRES_DATA_VOLUME` from your shell or `.env` and identify that
project's actual volume. The defaults give `timeline_postgres_data`. A
project migrated to the 18 volume may use `timeline_postgres18_data`.
Select only the volume belonging to this project.

The example below uses PostgreSQL 18. For a PostgreSQL 16 source, set
`source_major=16`, `source_mount=/var/lib/postgresql/data` and
`source_version_file=/source/PG_VERSION`.

```bash
source_volume=timeline_postgres_data
source_major=18
source_mount=/var/lib/postgresql
source_version_file=/source/18/docker/PG_VERSION
migration_container=timeline-pg-migration
docker volume inspect "$source_volume"
docker ps --filter "volume=$source_volume"
docker run --rm --network none \
  --mount "type=volume,src=$source_volume,dst=/source,readonly" \
  --entrypoint sh "postgres:${source_major}-alpine" \
  -ec 'test "$(cat "$1")" = "$2"' sh "$source_version_file" "$source_major"
```

The volume inspection and version check must succeed, and the container list
must be empty. Stop if the version differs from the selected source.
Never run two PostgreSQL servers against the same volume.

## 2. Start only the old database and back it up

This temporary container has no network and exposes no port. It can read the
old layout even if the new Compose service has already refused to start.
Leave its default database settings intact; this runbook assumes the original
`timeline` owner and database. A modified installation needs its own role,
database, extension, tablespace, and permissions inventory before proceeding.

```bash
docker run -d --name "$migration_container" --network none \
  --mount "type=volume,src=$source_volume,dst=$source_mount" \
  "postgres:${source_major}-alpine"
docker exec "$migration_container" pg_isready -h 127.0.0.1 -U timeline -d timeline
```

Repeat the readiness check until successful. Review active sessions and confirm
there are no application writers. Check for additional databases or roles:

```bash
docker exec "$migration_container" psql -X -U timeline -d timeline -c \
  "SELECT datname FROM pg_database WHERE NOT datistemplate;"
docker exec "$migration_container" psql -X -U timeline -d timeline -c \
  "SELECT rolname FROM pg_roles WHERE rolname !~ '^pg_' ORDER BY rolname;"
docker exec "$migration_container" psql -X -U timeline -d timeline -c \
  "SELECT extname, extversion FROM pg_extension ORDER BY extname;"
```

The default has databases `postgres` and `timeline`, role `timeline`, and
extension `plpgsql`. If you added data to `postgres`, extra databases, roles,
permissions, tablespaces, or extensions, stop and extend the backup/restore plan
to cover them. The commands below restore the application database using its
single default owner, without restoring custom grants.

Create a private backup directory **outside the repository**. Run the following
in Bash; `set -e` prevents continuing after a failed dump:

```bash
set -e
umask 077
backup_dir=$(mktemp -d "$HOME/timeline-pg-backup.XXXXXX")
docker exec "$migration_container" pg_dump -U timeline -d timeline \
  --format=custom --quote-all-identifiers > "$backup_dir/timeline.dump"
docker exec "$migration_container" pg_dumpall -U timeline \
  --globals-only > "$backup_dir/globals.sql"
test -s "$backup_dir/timeline.dump"
sha256sum "$backup_dir/timeline.dump" > "$backup_dir/timeline.dump.sha256"
docker stop "$migration_container"
```

Retain a protected second copy of this directory outside the Docker host. The
original volume and the stopped temporary container remain available. A dump
is only proven usable after a successful restore and comparison.

## 3. Restore into a fresh PostgreSQL 19 volume

Verify the target volume does not already contain data. For the default project
its name is `timeline_postgres19_data`. If it already exists, inspect it and
stop; do not overwrite it or resume a partial restore blindly.

```bash
docker volume ls --filter label=com.docker.compose.volume=postgres19_data
```

After confirming the target volume is absent for this project:

```bash
export POSTGRES_DATA_VOLUME=postgres19_data
docker compose up -d --wait --no-deps postgres
sha256sum -c "$backup_dir/timeline.dump.sha256"
```

Wait for readiness. Do not start the app, seed, or run application migrations
before restoring into this empty database:

```bash
docker compose exec -T postgres pg_restore -U timeline -d timeline \
  --exit-on-error --single-transaction --no-owner --no-acl \
  < "$backup_dir/timeline.dump"
docker compose exec -T postgres psql -X -v ON_ERROR_STOP=1 -U timeline -d timeline \
  -c 'ANALYZE;' -c 'SHOW server_version;' -c 'SHOW data_directory;'
```

Expect version 19 and `/var/lib/postgresql/19/docker`. A restore error blocks
cutover. Do not skip errors or run against a populated target.

## 4. Validate before reopening writes

Keep the app and workers stopped. You can restart the temporary migration container
(still network-isolated) to compare source and destination through `docker exec`.
Confirm exact row counts for **every application table**, schema/constraints,
sequences, extension availability, and the application's migration history.
Counts alone do not prove identical contents: compare full ordered exports or
content checksums for critical tables, and test representative reads and
permissions. Investigate every discrepancy before proceeding.

Recreate the destination container and confirm the restored data persists:

```bash
docker compose up -d --wait --no-deps --force-recreate postgres
```

After successful validation, change the existing `.env` entry to
`POSTGRES_DATA_VOLUME=postgres19_data` (add it if missing). Ensure future shells
and Compose invocations use that same value: an exported variable overrides
`.env`. Keep the existing `DATABASE_URL`, credentials, and other service volumes.
Apply any outstanding application migrations with `bun run db:migrate` using
the normal explicit environment-loading instructions, then start the app and
workers and resume intake. Verify local application reads and writes.

Keep the old volume and backups until the upgrade is verified and the new
database has its own tested backups. Never use `down -v` as migration cleanup:
it can remove both database volumes and other service data.

## Rollback boundary

Before PostgreSQL 19 accepts application writes, stop the 19 service and
restore the previous Compose configuration. Use the source's original image,
volume selection, and mount target from step 1. Stop the temporary migration
container before starting the previous Compose database on that volume.

After PostgreSQL 19 accepts writes, switching back to the old volume would lose
those new writes. Freeze writes and reconcile/export them before any rollback.
Retaining the old volume alone does not make post-cutover rollback lossless.
