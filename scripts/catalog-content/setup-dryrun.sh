#!/usr/bin/env bash
# Rebuilds joan_dryrun (or the DB named in $1, never joan_local) (local isolated test DB) from joan_local: full schema, data only for
# non-personal tables. Customer, order, enquiry and user tables stay empty. Local MySQL root only.
set -euo pipefail
BIN="${MYSQL_BIN:-/c/Program Files/MySQL/MySQL Server 8.4/bin}"
M="$BIN/mysql.exe"; D="$BIN/mysqldump.exe"
DATA_TABLES="__drizzle_migrations access_roles admin_activities ai_content_settings catalogue_brochures catalogue_categories catalogue_category_english catalogue_manufacturers catalogue_product_ai_backups catalogue_product_ai_content catalogue_product_category_links catalogue_product_english catalogue_products promotion_campaign_products promotion_campaigns"
TARGET_DB="${1:-joan_dryrun}"
case "$TARGET_DB" in joan_local) echo "refusing to overwrite joan_local"; exit 1;; esac
"$M" -uroot -h127.0.0.1 -e "DROP DATABASE IF EXISTS $TARGET_DB; CREATE DATABASE $TARGET_DB CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;"
"$D" -uroot -h127.0.0.1 --no-data --skip-triggers joan_local | "$M" -uroot -h127.0.0.1 "$TARGET_DB"
# shellcheck disable=SC2086
"$D" -uroot -h127.0.0.1 --no-create-info --skip-triggers --default-character-set=utf8mb4 joan_local $DATA_TABLES | "$M" -uroot -h127.0.0.1 --default-character-set=utf8mb4 "$TARGET_DB"
"$M" -uroot -h127.0.0.1 -N -e "SELECT 'products:', COUNT(*) FROM $TARGET_DB.catalogue_products; SELECT 'customers (must be 0):', COUNT(*) FROM $TARGET_DB.customer_profiles;"
