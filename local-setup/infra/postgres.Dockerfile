# Postgres 17 with pgvector, PostGIS and pg_partman.
#
# WHY: signals-dpg's `db:init` (apps/api/scripts/db_init.ts → create_items.sql)
# runs `CREATE EXTENSION vector` AND `CREATE EXTENSION postgis`. No single stock
# image ships both, and the official `postgis/postgis` image has NO arm64 build
# (breaks on Apple Silicon). So we base on `pgvector/pgvector:pg17` (multi-arch,
# already has pgvector) and add PostGIS from the PGDG apt repo the base image
# already configures. notification-service partitions its records with
# pg_partman, from the same repo.
FROM pgvector/pgvector:pg17

RUN apt-get update \
  && apt-get install -y --no-install-recommends postgresql-17-postgis-3 postgresql-17-partman \
  && rm -rf /var/lib/apt/lists/*
