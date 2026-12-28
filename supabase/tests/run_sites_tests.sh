#!/usr/bin/env bash
# Runs the sitter-site migration against a throwaway local Postgres. Usage: supabase/tests/run_sites_tests.sh [psql args]
set -euo pipefail
cd "$(dirname "$0")/../.."
P="${@:--h /tmp/pgtest -p 5544 -U postgres}"
DB=sites_test_$$
psql $P -qc "create database $DB" postgres
trap 'psql $P -qc "drop database $DB" postgres >/dev/null 2>&1 || true' EXIT
for f in supabase/tests/stub_schema.sql supabase/migrations/20261228_sitter_sites.sql supabase/migrations/20261230_sitter_site_calendar_email_gps.sql supabase/migrations/20261231_sitter_site_service_areas.sql supabase/migrations/20270101_sitter_site_card_on_file.sql supabase/migrations/20270102_sitter_site_logo.sql supabase/tests/sites_test.sql; do
  psql $P -q -v ON_ERROR_STOP=1 -d $DB -f $f >/dev/null || exit 1
done
echo "Sitter site tests passed"
