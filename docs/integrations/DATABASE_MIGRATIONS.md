# Миграции на интеграциите

Само нови таблици; нито една съществуваща таблица или колона не се променя. Данни не се изтриват.

| Миграция | Съдържание |
|---|---|
| `drizzle/0036_petite_morlun.sql` | `integration_settings`, `integration_operations`, `product_logistics`, `order_shipping`, `shipments`, `shipment_events` (+ 4 външни ключа към `order_requests`, `catalogue_products`, `order_shipping`, `shipments`) |

## Възстановяване (rollback)

Нищо извън тези таблици не ги препраща, затова се изтриват в обратен ред на зависимостите:

```sql
DROP TABLE shipment_events; DROP TABLE shipments; DROP TABLE order_shipping;
DROP TABLE product_logistics; DROP TABLE integration_operations; DROP TABLE integration_settings;
DELETE FROM __drizzle_migrations WHERE created_at = (SELECT MAX(created_at) FROM __drizzle_migrations);
```

## Номерация

В основния checkout има staged работа (`staff-username-login`) със собствена миграция `0036`. При обединяване на клоновете втората се пренумерира (файл, запис в `meta/_journal.json` и snapshot) **преди merge и с одобрение**. Production не се пипа, докато собственикът не одобри плана за внедряване.

## Безопасно решение за конфликта на 0036 (подготвено, не е изпълнено)

Текущо състояние: `drizzle/0036_petite_morlun.sql` (интеграции) е в този клон; `staff-username-login` в `Joan-website` ползва свой `0036`, още не е commit-нат. Клоновете не са обединявани и основният клон не е пипан.

План при обединяване (само с одобрение на собственика, преди merge):
1. Кой клон влиза пръв в `main` запазва `0036`. Вторият се пренумерира на `0037`: преименува се `.sql` файлът, пренумерира се записът в `drizzle/meta/_journal.json` (`idx`, `tag`, по-късен `when`), преименува/генерира се snapshot `0037_snapshot.json` с `prevId` = id на `0036`.
2. Двете миграции са независими (интеграционната само добавя нови таблици; staff-login не пипа тях), затова редът не влияе на схемата.
3. Тест на празна база: `drizzle-kit migrate` върху копие → `pnpm exec vitest run` с `INTEGRATIONS_DB_TESTS=1`.
4. Production: миграцията се прилага ръчно след бекъп по `docs/superhosting-backup-and-access-runbook.md`; rollback — блокът по-горе.
