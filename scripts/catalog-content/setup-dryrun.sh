#!/usr/bin/env bash
# Rebuilds joan_dryrun (local isolated test DB) from joan_local: full schema, data only for
# non-personal tables. Customer, order, enquiry and user tables stay empty. Local MySQL root only.
set -euo pipefail
BIN="${MYSQL_BIN:-/c/Program Files/MySQL/MySQL Server 8.4/bin}"
M="$BIN/mysql.exe"; D="$BIN/mysqldump.exe"
DATA_TABLES="__drizzle_migrations access_roles admin_activities ai_content_settings catalogue_brochures catalogue_categories catalogue_category_english catalogue_manufacturers catalogue_product_ai_backups catalogue_product_ai_content catalogue_product_category_links catalogue_product_english catalogue_products promotion_campaign_products promotion_campaigns"
"$M" -uroot -h127.0.0.1 -e "DROP DATABASE IF EXISTS joan_dryrun; CREATE DATABASE joan_dryrun CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;"
"$D" -uroot -h127.0.0.1 --no-data --skip-triggers joan_local | "$M" -uroot -h127.0.0.1 joan_dryrun
# shellcheck disable=SC2086
"$D" -uroot -h127.0.0.1 --no-create-info --skip-triggers --default-character-set=utf8mb4 joan_local $DATA_TABLES | "$M" -uroot -h127.0.0.1 --default-character-set=utf8mb4 joan_dryrun
"$M" -uroot -h127.0.0.1 -N -e "SELECT 'joan_dryrun products:', COUNT(*) FROM joan_dryrun.catalogue_products; SELECT 'joan_dryrun customers (must be 0):', COUNT(*) FROM joan_dryrun.customer_profiles;"
