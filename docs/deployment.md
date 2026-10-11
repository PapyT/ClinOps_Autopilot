# Deployment and migration

This upgrade is a source-code deliverable. The Vercel frontend project is `clin-ops-autopilot` (https://clin-ops-autopilot.vercel.app). Its details and deployments are currently inaccessible to the connected credential: Vercel returns 403 for the `sentara-health` team scope. No production database was modified and no live rollout is claimed. A ClinOps Supabase/backend project still needs to be identified before the v2 hospital login can be released.

## Required services

- Supabase project with Auth, Postgres and private Storage. Apply `db/007_hospital_platform.sql` as a database administrator. Authenticated browser users have limited read policies and cannot write records or run queue/decision RPCs. API authorization checks every hospital membership and resource separately.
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
