#!/usr/bin/env bash
set -euo pipefail
if [[ "${FAM_DISPOSABLE_DB_TEST:-}" != 1 || "${PGHOST:-}" != localhost || "${PGDATABASE:-}" != postgres ]]; then
  echo disposable_database_required >&2
  exit 1
fi
# The CI service may see a Docker bridge address; constrain the client endpoint.
unset PGHOSTADDR PGSERVICE PGSERVICEFILE PGOPTIONS
export PGAPPNAME=fam-historical-disposable
export PGPORT=5432
psql -X -v ON_ERROR_STOP=1 -c 'create database fam_historical_profile_rehearsal'
psql -X -v ON_ERROR_STOP=1 -d fam_historical_profile_rehearsal \
  -f tests/sql/fam-historical-profile-grants-rehearsal.sql
