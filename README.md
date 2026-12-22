# RECONLY — AI-Powered Receivables Reconciliation & Unapplied Cash (Case C)

Hybrid **rules-first + AI-assisted** reconciliation workbench. AI proposes and explains; deterministic rules guard
financial correctness; a human approves; a separate controller posts; every step is hash-chain audited.

## Run
### Production (single server)
```powershell
cd frontend
npm install
npm run build
cd ..\backend
pip install -r requirements.txt
python -m uvicorn app.main:app --port 8000
# open http://localhost:8000
```
### Development (React + Vite HMR)
```powershell
# Terminal 1: backend
cd backend; python -m uvicorn app.main:app --port 8000
# Terminal 2: frontend (proxies /api -> :8000)
cd frontend; npm run dev
# open http://localhost:5173
```
Optional AWS Bedrock (Amazon Nova Lite): `set RECONLY_USE_BEDROCK=1` (+ AWS credentials, `AWS_REGION`, `BEDROCK_MODEL_ID`).
Without it a deterministic fallback extractor is used — the app never blocks on the model.

Tests: `python -m pytest -q` (in `backend/`).

## Layout
| Path | Purpose |
|---|---|
| `backend/app/engine.py` | normalise → eligibility → candidates (bundled/partial/subset) → ranking → conflicts → status |
| `backend/app/ai.py` | Bedrock extraction/explanation, output validation vs source, prompt-injection flags |
| `backend/app/workflow.py` | approve / reject / clarify / post / reverse, RBAC, segregation of duties, idempotent posting, ledger adapter |
| `backend/app/evaluate.py` | rules-only vs hybrid on golden dataset + 17 control tests (computed live) |
| `backend/app/seed.py` | 22 synthetic scenarios with ground truth |
| `frontend/` | Dashboard · Upload · AI Suggestions · Finance Review · Audit Trail · Validation |

## Roles (mock IAM via `X-User` / `X-Role`, replace with SSO in production)
`reviewer` approve/reject/clarify · `controller` post/reverse (cannot be the approver) · `viewer` read-only.

## Key design rules
* AI has **no code path** to approve or post; its output is schema/source-validated.
* Scores are illustrative weights (payer 30, reference 30, amount 25, date 10, remittance 5), **not probabilities**.
* Conflicts are never overridden by a score; blocking conflicts need a written justification to approve.
* Hard invariants (customer ownership, currency, balance, duplicate txn) are re-checked at approval **and** posting.
