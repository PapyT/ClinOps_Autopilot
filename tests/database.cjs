const { PGlite } = require("@electric-sql/pglite");
const { pgcrypto } = require("@electric-sql/pglite/contrib/pgcrypto");
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");

async function main() {
  const db = new PGlite({ extensions: { pgcrypto } });
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
 create schema auth; create schema storage;
 create table auth.users(id uuid primary key);
 create function auth.uid() returns uuid language sql as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
 grant usage on schema auth to authenticated;grant execute on function auth.uid() to authenticated;
 create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);`);
  await db.exec(
    fs.readFileSync(
      path.join(__dirname, "../db/007_hospital_platform.sql"),
      "utf8",
    ),
  );
  console.log("PASS: complete standalone migration applies");
  const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
  const h1 = id(1),
    h2 = id(2),
    u1 = id(11),
    u2 = id(12),
    admin = id(13),
    p1 = id(21),
    p2 = id(22),
    m1 = id(31),
    m2 = id(32),
    ma = id(33),
    t1 = id(41),
    t2 = id(42);
  await db.query(`insert into auth.users values($1),($2),($3)`, [
    u1,
    u2,
    admin,
  ]);
  await db.query(
    `insert into clinops_hospitals(id,name,entry_code) values($1,'Hospital A','HOSP-A'),($2,'Hospital B','HOSP-B')`,
    [h1, h2],
  );
  await db.query(
    `insert into clinops_memberships(id,hospital_id,user_id,role,full_name,login_name,must_change_password) values($1,$2,$3,'participant','Patient A','a',false),($4,$5,$6,'participant','Patient B','b',false),($7,$2,$8,'admin','Admin','admin',false)`,
    [m1, h1, u1, m2, h2, u2, ma, admin],
  );
  await db.query(
    `insert into clinops_trials(id,hospital_id,name) values($1,$2,'Trial A'),($3,$4,'Trial B')`,
    [t1, h1, t2, h2],
  );
  await db.query(
    `insert into clinops_participants(id,hospital_id,membership_id,trial_id,participant_code) values($1,$2,$3,$4,'P-A'),($5,$6,$7,$8,'P-B')`,
    [p1, h1, m1, t1, p2, h2, m2, t2],
  );
  async function submit(
    h,
    p,
    m,
    c,
    body,
    key,
    fingerprint = body,
    attachments = [],
  ) {
    return (
      await db.query(
        `select clinops_submit($1,$2,$3,$4,$5,'portal',$6,$7,$8) result`,
        [h, p, m, c, body, key, fingerprint, attachments],
      )
    ).rows[0].result;
  }
  const a = await submit(h1, p1, m1, null, "I have a headache", "a");
  const retry = await submit(h1, p1, m1, null, "I have a headache", "a");
  assert.equal(a.case_id, retry.case_id);
  assert.equal(retry.duplicate, true);
  await assert.rejects(
    () => submit(h1, p1, m1, null, "changed", "a"),
    /Idempotency/,
  );
  console.log(
    "PASS: network retry is idempotent; key reuse with different content is rejected",
  );
  const b = await submit(h2, p2, m2, null, "Hospital B report", "b");
  await assert.rejects(
    () => submit(h1, p2, m1, null, "wrong hospital", "cross"),
    /query returned no rows/,
  );
  await assert.rejects(
    () => submit(h1, p1, m2, null, "wrong actor", "actor"),
    /Invalid membership/,
  );
  await assert.rejects(
    () => submit(h1, p1, m1, b.case_id, "cross followup", "cross-case"),
    /query returned no rows/,
  );
  console.log(
    "PASS: participant, actor, and follow-up hospital boundaries hold",
  );
  await submit(h1, p1, m1, a.case_id, "My headache is worse", "followup");
  assert.equal(
    (
      await db.query(
        `select count(*)::int n from clinops_messages where case_id=$1`,
        [a.case_id],
      )
    ).rows[0].n,
    2,
  );
  console.log(
    "PASS: worsening follow-up is retained, never suppressed by symptom overlap",
  );
  async function transition(version, state, changes, reply = "") {
    return (
      await db.query(`select clinops_transition($1,$2,$3,$4,$5,$6,$7) result`, [
        h1,
        a.case_id,
        ma,
        version,
        state,
        changes,
        reply,
      ])
    ).rows[0].result;
  }
  const c = await transition(2, "IN_REVIEW", { notes: "Review started" });
  await assert.rejects(
    () =>
      transition(2, "APPROVED", { notes: "Stale approval", severity: "Mild" }),
    /CASE_CONFLICT/,
  );
  await assert.rejects(
    () => transition(c.version, "APPROVED", { severity: "Mild" }),
    /notes required/,
  );
  const approved = await transition(
    c.version,
    "APPROVED",
    {
      notes: "Reviewed source",
      severity: "Severe",
      symptoms: ["Headache"],
      category: "AE",
    },
    "My corrected reply",
  );
  assert.equal(
    (
      await db.query(
        `select body from clinops_messages where direction='outbound' and case_id=$1`,
        [a.case_id],
      )
    ).rows[0].body,
    "My corrected reply",
  );
  await assert.rejects(
    () =>
      transition(approved.version, "APPROVED", {
        notes: "Duplicate approval",
        severity: "Severe",
      }),
    /INVALID_TRANSITION/,
  );
  await assert.rejects(
    () => transition(approved.version, "SUBMITTED", {}),
    /Submission reference/,
  );
  console.log(
    "PASS: human edits persist; stale/repeated decisions and unreceipted submissions are rejected",
  );
  const job = (await db.query(`select clinops_claim('clinops_jobs') result`))
    .rows[0].result;
  await db.query(`select clinops_complete_assessment($1,$2,$3,'transcript')`, [
    job.id,
    job.lease_token,
    {
      symptoms: ["nausea"],
      severity: "Mild",
      urgency: "Routine",
      category: "AE",
      seriousness_criteria: [],
      expectedness: "Unknown",
      summary: "AI suggestion",
      uncertainties: [],
      emotional_distress: false,
      medicine_mentions: [],
    },
  ]);
  assert.equal(
    (
      await db.query("select severity from clinops_cases where id=$1", [
        a.case_id,
      ])
    ).rows[0].severity,
    "Severe",
  );
  await assert.rejects(
    () =>
      db.query(`select clinops_complete_assessment($1,$2,'{}','')`, [
        job.id,
        job.lease_token,
      ]),
    /Lease no longer owned/,
  );
  console.log(
    "PASS: AI cannot overwrite human severity; expired/completed lease cannot commit",
  );
  await db.query(
    `select clinops_alert($1,$2,'Alert','Review this report','one-alert')`,
    [h1, a.case_id],
  );
  await db.query(
    `select clinops_alert($1,$2,'Alert','Review this report','one-alert')`,
    [h1, a.case_id],
  );
  assert.equal(
    (
      await db.query(
        `select count(*)::int n from clinops_notifications where dedupe_key='one-alert'`,
      )
    ).rows[0].n,
    1,
  );
  console.log("PASS: scheduler alerts are deduplicated in the database");
  await db.exec(
    `set role authenticated; select set_config('request.jwt.claim.sub','${u1}',false);`,
  );
  const visible = (await db.query("select id from clinops_cases")).rows;
  assert.deepEqual(
    visible.map((x) => x.id),
    [a.case_id],
  );
  const messages = (
    await db.query("select distinct hospital_id from clinops_messages")
  ).rows;
  assert.deepEqual(
    messages.map((x) => x.hospital_id),
    [h1],
  );
  await assert.rejects(
    () => db.query(`update clinops_cases set state='CLOSED'`),
    /permission denied/,
  );
  await assert.rejects(
    () => db.query(`select clinops_claim('clinops_jobs')`),
    /permission denied/,
  );
  await assert.rejects(
    () => db.query("select ai_assessment from clinops_cases"),
    /permission denied/,
  );
  await assert.rejects(
    () => db.query("select assessment from clinops_messages"),
    /permission denied/,
  );
  await db.exec("reset role");
  console.log(
    "PASS: RLS isolates participants; authenticated users cannot write records or claim jobs",
  );
  const before = (await db.query("select count(*)::int n from clinops_cases"))
    .rows[0].n;
  await assert.rejects(
    () =>
      submit(h1, p1, m1, null, "invalid attachment", "bad-attachment", "x", [
        id(999),
      ]),
    /Attachment is unavailable/,
  );
  assert.equal(
    (await db.query("select count(*)::int n from clinops_cases")).rows[0].n,
    before,
  );
  console.log(
    "PASS: invalid attachment rolls back the entire receipt transaction",
  );
  await assert.rejects(
    () => db.query("update clinops_audit set action='altered'"),
    /cannot be changed/,
  );
  const integration = id(60),
    ingress = id(61);
  await db.query(
    "insert into clinops_integrations(id,hospital_id,provider,label,secret_env) values($1,$2,'email','Inbox','CLINOPS_TEST')",
    [integration, h1],
  );
  await db.query(
    "insert into clinops_unmatched(id,hospital_id,integration_id,source_id,sender,body,media,state) values($1,$2,$3,'email-1','unknown@example.com','Report','[{\"attachment_id\":\"retained\"}]','done')",
    [ingress, h1, integration],
  );
  await db.query("select clinops_link_ingress($1,$2,$3,$4)", [
    h1,
    ingress,
    p1,
    ma,
  ]);
  const raw = (
    await db.query("select * from clinops_unmatched where id=$1", [ingress])
  ).rows[0];
  assert.equal(raw.state, "pending");
  assert.equal(raw.participant_id, p1);
  assert.equal(raw.media.length, 1);
  const claimed = (
    await db.query("select clinops_claim('clinops_unmatched') result")
  ).rows[0].result;
  assert.equal(claimed.id, ingress);
  await assert.rejects(
    () =>
      db.query("select clinops_link_ingress($1,$2,$3,$4)", [
        h1,
        ingress,
        p1,
        ma,
      ]),
    /Ingress conflict/,
  );
  const analytics = (
    await db.query("select clinops_analytics($1) result", [h1])
  ).rows[0].result;
  assert.equal(analytics.total, 1);
  assert.equal(analytics.participants, 1);
  await assert.rejects(
    () => db.query("select clinops_deactivate($1,$2,$3)", [h1, ma, ma]),
    /Invalid administrator/,
  );
  console.log(
    "PASS: audit immutability, internal-field privacy, durable media linking and tenant analytics",
  );
  await db.close();
  console.log("Database workflow tests passed.");
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
