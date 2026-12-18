# Text-first research (2026-12-15) — shared by Claude and Codex

Work dir: `C:\Users\user\Desktop\redisgn\Joan-website-catalog\.catalog-work\research-text\`. Chunks `chunks/cNNN.json` (15 products: productId, name, brand, sku, category, description, conflict?). Results `results/<productId>.json`.

## Claim a chunk (atomic, no duplicates) — take chunks in the order of `chunks/order.txt` (most identifiable first)
Bash: `cd .catalog-work/research-text/chunks && for n in $(cat order.txt); do f=$n.json; if (set -o noclobber; echo "<agent-id> $(date -Is)" > $n.owner) 2>/dev/null; then echo $n; break; fi; done` → you own that chunk. Stale owner (>40 min, results missing) may be taken over by deleting the .owner file.

## HARD RULES (a 2026-12-15 wave failed by skipping these)
- EVERY product gets its OWN searches: no "same series" shortcut and no batch-wide `none`. Minimum before `confidence:"none"`: 2 different WebSearch queries (name+brand; name+sku/size, one in another language) AND at least 2 result pages opened with WebFetch. Record the queries and URLs tried in `notes`.
- A series of sizes/variants may reuse the SAME manufacturer page, but each product still needs its own check of the exact size/variant.
- Own-brand lines (PREMIUM, CF, HERLY, SPARTA, MTX…) are still searched; `none` is acceptable only with the evidence above.
- Do not stop after one chunk: take the next one until you have done 3.

## Per product (max ~8 tool calls, then move on)
1. WebSearch by brand + name + sku/model (BG, then EN/other language if the brand is foreign). Barcode/EAN if present. Prefer manufacturer site, technical data sheets, big distributors.
2. Open ≥2 INDEPENDENT sites (WebFetch). BG+EN of one shop = one source. Same product only if model/code AND size/variant match. Same photo is not proof.
3. Facts only from pages that are an `exact` match; `quote` must be verbatim and contain `value`. No prices, stock, warranty, ads. Disagreement between sites → `contradictions` (the fact is dropped).
4. If the product has `conflict` (name vs description disagree): decide which value is right from the sources and say so in `notes`; otherwise confidence `none`.
5. Not identified in budget → write `confidence:"none"` + reason in notes, go on. Never invent.
Reuse: products of the same series (e.g. same model, different size) may reuse the page/facts, but check the specific size/variant.

## Result file `results/<productId>.json` (Write, valid JSON, forward slashes)
```
{"productId":N,"name":"…","imageFile":"","imageSha256":"text","researchedAt":"<iso>","methods":["текстово търсене"],"pagesChecked":N,
 "matches":[{"url":"https://…","site":"host","verdict":"exact|probable|similar|none","evidence":["модел X съвпада","размер Y съвпада"]}],
 "identity":{"brand":"…","model":"…","catalogNo":"…","barcode":"…"},
 "facts":[{"label":"…","value":"…","url":"https://… (an exact match)","quote":"verbatim text containing value"}],
 "unconfirmed":[],"contradictions":[],"confidence":"high|medium|low|none","notes":"…"}
```
Validity (code: `validateResult`): exact needs ≥2 evidence; text-only needs ≥2 distinct hosts among exact matches and a model/catalogNo/barcode. Brand alone is not an identity.

## After research (coordinator)
`catalog batch --claim <agent> --research .catalog-work/research-text/results --size 20` → writer → `validate` → reviewer (other agent) → `coord-cli submit-batch/review-batch` → `import <id> --target local --apply --backup <file>`.
