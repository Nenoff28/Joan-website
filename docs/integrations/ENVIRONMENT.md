# Environment variables (само имена, без стойности)

Файлът `.env` в worktree-а е в `.gitignore`. Стойностите не се записват в репото, документацията, тестовете или логовете.

| Променлива | Предназначение |
|---|---|
| `PORT` | `3100` в интеграционния worktree |
| `DATABASE_URL` | само към `joan_integrations_test` |
| `CANONICAL_ORIGIN` | `http://localhost:3100` |
| `INTEGRATIONS_ENV` | `local-test`; реалният режим се отказва, докато не е `production` |
| `SPEEDY_API_BASE_URL` | `https://api.speedy.bg/v1` (един и същ endpoint за тест и реален режим) |
| `SPEEDY_API_USERNAME` / `SPEEDY_API_PASSWORD` | тестови API потребител на Speedy |
| `SPEEDY_MODE` | `test` или `live`; определя се от credentials, не от адреса |
| `ECONT_API_URL`, `ECONT_USERNAME`, `ECONT_PASSWORD` | Етап 2, само demo среда на Econt |
| `ZERON_*` | Етап 3, след получаване на документация |

Старите `SPEEDY_USERNAME` / `SPEEDY_PASSWORD` (реален акаунт) **не се задават** в интеграционния `.env`.
