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
