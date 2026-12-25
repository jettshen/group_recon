# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with this repository.

## What this is

團購對帳小幫手: a static, backend-less web tool. Buyers fill in name / last-5 digits of transfer account / amount due in a Google Sheet; the organizer uploads a bank deposit CSV and the tool reconciles who has paid. UI text and README are in Traditional Chinese (zh-Hant-TW); keep user-facing strings in that language.

## Commands

- Run all tests: `node --test test/`
- Run one test file / by name: `node --test test/recon.test.mjs` / `node --test --test-name-pattern='金額不符' test/`
- Run the app: open `index.html` directly in a browser (no build, no dependencies, no package.json).

## Architecture

- `recon.js` is a UMD module holding **all logic** (CSV parsing, Big5/UTF-8 decoding, column detection, building order/bank rows, `reconcile`, LINE text, and a dependency-free `toXlsx` that hand-writes a minimal xlsx zip in "store" mode). It is loaded via `<script>` in the browser (global `Recon`) and via `require` in node tests. Keep it free of DOM and network access.
- `index.html` is the entire UI (inline CSS + inline script). It holds state in `S`, calls `Recon.*`, and renders with template strings (use `esc()` for any user data). The page makes no network requests at all; orders and bank data come only from user-uploaded CSV files.
- Pipeline: `parseCsv` → `findHeaderRow` (bank files have noise rows before the header) → `detectColumns` (regex `PATTERNS`, user can override via dropdowns) → `buildOrders` / `buildBank` (bank keeps credit/deposit rows only; last-5 comes from the account column, falling back to a 5-digit number in memo/summary) → `reconcile`.
- `reconcile` matching is ordered and each bank row is consumed at most once: (1) last5 + amount exact → `paid`; (2) multiple deposits with same last5 summing to amount → `paid` + `split` flag; (3) same last5, different amount → `mismatch` with `diff`; (4) same amount but bank last5 missing or not belonging to any order → `suspect` (never auto-confirmed). Otherwise `unpaid`; leftover bank rows are `unmatchedBank`. Amounts are compared in cents. Order flags: `badLast5`, `dup5`, `dupName`, `noAmount`.
- Exports: `exportData()` in `index.html` builds the rows once for both the CSV and Excel buttons (Excel puts unmatched bank rows on a second sheet). Keep `toXlsx` dependency-free (no CDN/library) to honor the privacy constraint; no Excel/LibreOffice is available locally, so check output by opening it with `openpyxl`.
- Manual overrides ("標記已收") live only in UI state `S.manual` and are cleared whenever files or column mappings change; they are applied on top of `reconcile` results at render/export time, not inside `recon.js`.
- Changing status names or flags in `recon.js` requires updating `LBL` / `FLAG` maps and the filter chips in `index.html`, plus the README rules table.

## Releasing

Bump `VERSION` in `recon.js`, then regenerate checksums with `shasum -a 256 index.html recon.js LICENSE > SHA256SUMS`, commit, and tag `vX.Y.Z`. `SHA256SUMS` goes stale on any edit to those files. The version/checksum scheme only makes tampering detectable; it cannot prevent copies from being modified.

## Privacy constraint

Everything must stay client-side: no uploading, storage, cookies, analytics, or extra network calls. The README and page footer promise this. Test fixtures in `test/fixtures/` must be fictional data.
