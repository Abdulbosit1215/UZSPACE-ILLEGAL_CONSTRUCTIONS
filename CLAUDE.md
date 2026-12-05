# CLAUDE.md - Uzspace Challenge 2 (illegal-construction monitoring, New Tashkent)

Working copy of `new-tashkent-change-queue` made 6 Dec 2026 (original: C:\Users\Abdulbosit\.gemini\antigravity\scratch\new-tashkent-change-queue).
Submission deadline: 6 Dec 2026. Read README.md first (results, audit, constants, limitations, cadastre section).

## Run
- `.\run_app.ps1` starts the web app on http://127.0.0.1:8011/ (uses `.venv` here if present, else the original project's `.venv`).
- Tests: `$env:PYTHONPATH=(Get-Location); <venv>\Scripts\python.exe -m pytest -q` (17 should pass).
- Rebuild the frontend: `cd frontend; npm install; npm run build` (frontend/dist is served by the backend).
- Rebuild outputs from cached rasters: `python -m backend.pipeline.run_pipeline --outputs-only --skip-tune`.
- Docker: `docker compose up --build` (target `serve`, no torch; mounts data pack, cache/, outputs/). `--profile pipeline run --rm pipeline` rebuilds cache/. Docker is not installed on this machine, so the image has not been built here; the slim `requirements.txt` was checked in a clean venv.
- Data pack: set `DATA_PACK_DIR=C:\Users\Abdulbosit\Downloads\uzspace_ch2_new_tashkent_pack\uzspace_ch2_new_tashkent_pack`.

## Rules for changes
- Tune only on the 8 development points; the 26 validation points are report-only.
- `status` stays `requires_review`; physical change only, never a legal finding. Triage is a separate field.
- Every constant must be documented in README ("Where each constant comes from"). Hand-set weights are labelled as such.
- Audit labels in `audit/` are AI visual labels, not expert labels; keep that wording.
- Cadastre (Dec 2026 snapshot) is context only: `cache/cadastre_aoi.gpkg`, built by `backend/pipeline/extract_cadastre_aoi.py` (needs duckdb; the national parquet files are in `C:\Users\Abdulbosit\.gemini\antigravity\scratch\uzbekistan-cadastre-data`).

## Known open items
- Map draws all 1,985 polygons in one colour; colour by tier / hide tier C by default.
- CSV export, tier filter and field-penalty slider not clicked through in a browser.
- Tashkent-city genplan / prohibited-zone layers (`...\scratch\tashkent-gis-data\raw_full`) not used yet.
- Port 8010 may hold an old server; use 8011.
