# Deployment and migration

Deployment status checked on 2026-10-11: Vercel access to `sentara-health` is restored. The frontend project is `clin-ops-autopilot` (https://clin-ops-autopilot.vercel.app); production still serves the legacy `main` commit. The upgraded branch has a Ready preview. The existing frontend identifies Supabase project `pazuavxernrcjsxfczzc` (`clinops-autopilot`) and the API at https://clinops-autopilot.onrender.com. The additive hospital schema has been applied to that Supabase project. The Render backend still exposes the legacy routes and returns 404 for `/api/v2/health`. The new frontend must not be promoted until the API, worker and first hospital accounts are ready.

## Remaining Render rollout

Create a staging Render web service from `feature/hospital-platform`, using the Dockerfile in `backend` with `backend` as the service root. Configure `SUPABASE_URL=https://pazuavxernrcjsxfczzc.supabase.co`, the matching `SUPABASE_SERVICE_ROLE_KEY` as a server secret, and exact production/preview origins in `CLINOPS_ALLOWED_ORIGINS`. Set the Vercel preview branch's `NEXT_PUBLIC_API_URL` to this staging service's HTTPS base URL and rebuild the preview. Never paste the service key into a frontend variable.

Create a separate Render background worker from the same branch, root and Docker image, with command `python -m portal.worker` and the same server environment. Run the provisioning command in the API service shell (see README) to create the first hospital/admin, then confirm `/api/v2/health`, hospital-code lookup and the preview login/report flow. Schedule the production cutover: merge PR #1, update the existing production Render service to the same Docker setup and server environment, switch the worker to `main`, and check the Vercel production build. Keep the existing API hostname so the production `NEXT_PUBLIC_API_URL` remains valid. Do not run the worker inside a frontend serverless function.

## Required services

- Supabase project with Auth, Postgres and private Storage. Apply `db/007_hospital_platform.sql`, followed by `db/008_hospital_security_hardening.sql`, as a database administrator. Authenticated browser users have limited read policies and cannot write records or run queue/decision RPCs. API authorization checks every hospital membership and resource separately.
- Python API process: `python main.py` from `backend`. Deploy with `backend/Dockerfile` to include ffmpeg. Expose HTTPS, set `PORT`, server credentials and `CLINOPS_ALLOWED_ORIGINS` to the exact production frontend origin.
- Separate worker process using the same image and environment: `python -m portal.worker`. Run continuously, without sleeping when idle. Multiple workers may claim independent jobs; database leases and conditional completion control retries. Set provider/AI credentials on both API and worker, never the frontend.
- Next.js frontend: project root `frontend`, build `npm ci && npm run build`, run `npm start` or use a Next.js host. Set the three `NEXT_PUBLIC_` values **before building**. They identify the same Supabase project as the API. Serve HTTPS for camera and microphone access.

Configure trusted reverse-proxy IPs in your ASGI host rather than accepting client-supplied forwarded headers. The default socket-based rate limit can be shared by users behind one proxy unless the deployment resolves trusted client IPs. Disable public Supabase user signup: all platform accounts are provisioned by administrators/staff. Configure Supabase password/auth rate limits and short access-token lifetimes; this app does not replace hosted Auth security controls.

## Existing data

The new `clinops_*` tables and private bucket are additive. Legacy migrations and source remain for reference, but legacy unauthenticated routes and webhooks are not mounted. Back up existing data and export legacy reports before cutover. Identify the actual hospital, trial and participant associated with each record; hospital assignment cannot safely be inferred from an unscoped legacy row. Import confirmed reports through the staff Import a report screen with original text/files. Keep the original legacy ID in the report text for traceability. Historical case timestamps and old approval state are not automatically replayed. Plan a supervised bulk migration if the legacy dataset is large.

For rollback, restore the previous application deployment and disable new ingress. Do not delete the new schema: new receipts must be reconciled into the restored workflow. Rotate old webhook endpoints and stop the legacy Telegram bot/scheduler to avoid competing consumers.

## Cutover acceptance

Provision two hospitals with test participants. Check cross-hospital login, report access, attachments, temporary-password change, return sign-in and idle lock. Send text, recorded audio, a video and a PDF. Kill/restart a worker during analysis and replay an external receipt. Confirm a single preserved message with eventual processing/manual review. Confirm human edits, follow-ups, review version conflicts, deadlines and recorded submission references. Verify external provider receipts and unknown-sender review using each hospital's actual sandbox credentials.

Monitor failed ingress, analysis and delivery queues, database backups, storage growth and worker health. Alerting, retention rules, access reviews and clinical validation need operational owners before use with real participants.
