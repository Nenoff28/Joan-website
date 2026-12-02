# Визуално проучване (опашка B) — структура за интеграция с Dashboard

Статус: тестова фаза. Нищо от тук не пише в `state.json`, `joan_local` или `.catalog-work/manual/`.

## Файлове (само за четене от Dashboard-а)
| Път | Съдържание |
|---|---|
| `.catalog-work/visual/queue.json` | `{at,total,uniqueImages,noImage,counts,items:[{productId,name,brand,why,image,sha256,dupOf?}]}` — опашка B без припокривания; `image` е относителен път от корена на проекта (`client/public/media/...`), `dupOf` = същата снимка като друг продукт (проучва се веднъж) |
| `.catalog-work/visual/results/<productId>.json` | резултат от проучване (`VisualResult`, по-долу) |
| `.catalog-work/visual/results/_log.jsonl` | по един ред на продукт: инструменти, брой сайтове, време |
| `.catalog-work/visual-tests/<id>/` | изолирани тестове: `results/`, `input.json`, `writer.json`, `output.json`, `validation.json`, `review.json` |

## `VisualResult`
```
productId, name, imageFile (отн. път), imageSha256, researchedAt (ISO)
methods[]            напр. "Google Lens (качване на файл)", "WebSearch"
pagesChecked         брой отворени продуктови страници
matches[]            { url (https), site, verdict: exact|probable|similar|none, evidence[] }
identity             { brand?, model?, catalogNo?, barcode? }
facts[]              { label, value, url, quote }  — само от exact съвпадение, quote съдържа value
unconfirmed[]        твърдения без потвърждение
contradictions[]     установени противоречия (блокират обогатяването)
confidence           high|medium|low|none
notes                причина при липса/блокиране
```
Показване: оригиналната снимка = `imageFile`; намерени за сравнение = `matches[].url`; източници = `facts[].url`; потвърдени характеристики = `facts`; увереност = `confidence`; причина за отказ = `notes`/`contradictions` и `review.json` на теста; генерирано съдържание = `output.json` в папката на теста.

## Правила (изпълнява се в `scripts/catalog-content/visual.ts`)
- `exact` изисква ≥2 доказателства за идентичност; еднаква снимка не е доказателство.
- Към писача отиват само `usableFacts()` — факти от `exact` страница, https URL, дословен цитат, без противоречия.
- Пишещият път към базата остава съществуващият `import` с `source_urls` само от тези URL.

## Нужни промени в общия интерфейс
Няма. Не са добавяни статуси в `state.json`. При масово стартиране (след одобрение) ще предложа нов статус `researched` — първо ще бъде съгласуван.
