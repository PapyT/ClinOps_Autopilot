"use client";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { Plus, Copy, KeyRound, ShieldCheck } from "lucide-react";
import { useAuth } from "@/lib/auth";
import {
  Credentials,
  Member,
  Participant,
  Trial,
  errorMessage,
  post,
  request,
} from "@/lib/portal";
import { Shell } from "./shell";
import { Badge, Empty, ErrorBox, Modal } from "./ui";
export function AccountManager({ team = false }: { team?: boolean }) {
  const { member } = useAuth();
  const [participants, setParticipants] = useState<Participant[]>([]);
  const [members, setMembers] = useState<Member[]>([]);
  const [trials, setTrials] = useState<Trial[]>([]);
  const [show, setShow] = useState(false);
  const [credentials, setCredentials] = useState<Credentials | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const [form, setForm] = useState({
    full_name: "",
    login_name: "",
    email: "",
    phone: "",
    trial_id: "",
    language: "English",
    telegram_id: "",
    role: team ? "staff" : "participant",
  });
  const load = useCallback(async () => {
    if (!member || member.role === "participant" || member.must_change_password)
      return;
    try {
      const [p, m, t] = await Promise.all([
        request<{ data: Participant[] }>("/participants"),
        request<{ data: Member[] }>("/members"),
        request<{ data: Trial[] }>("/trials"),
      ]);
      setParticipants(p.data);
      setMembers(m.data);
      setTrials(t.data);
    } catch (e) {
      setError(errorMessage(e));
    }
  }, [member]);
  useEffect(() => {
    let active = true;
    queueMicrotask(() => {
      if (active) void load();
    });
    return () => {
      active = false;
    };
  }, [load]);
  async function create(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const c = await post<Credentials>("/accounts", {
        ...form,
        email: form.email || null,
        telegram_id: form.telegram_id || null,
        phone: form.phone || null,
        trial_id: team ? null : form.trial_id || null,
      });
      setCredentials(c);
      setShow(false);
      setForm({
        full_name: "",
        login_name: "",
        email: "",
        phone: "",
        trial_id: "",
        language: "English",
        telegram_id: "",
        role: team ? "staff" : "participant",
      });
      await load();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  async function reset(id: string) {
    setBusy(true);
    try {
      setCredentials(await post<Credentials>(`/members/${id}/reset-password`));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  async function deactivate(id: string) {
    setBusy(true);
    try {
      await post(`/members/${id}/deactivate`);
      await load();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  const rows = team
    ? members.filter((m) => m.role !== "participant")
    : participants;
  return (
    <Shell
      title={team ? "Your hospital team" : "Trial participants"}
      description={
        team
          ? "Give each team member the right access to your hospital."
          : "Enrol participants and give them a direct connection to their care team."
      }
    >
      <div className="toolbar">
        <span>
          {rows.length} {team ? "team members" : "participants"}
        </span>
        <button
          className="btn btn-primary"
          onClick={() => {
            setShow(true);
            setError("");
          }}
        >
          <Plus size={18} /> {team ? "Add team member" : "Enrol participant"}
        </button>
      </div>
      <ErrorBox message={error} />
      {!rows.length ? (
        <Empty
          title={
            team ? "Build your care team" : "A simpler way to stay connected"
          }
          description={
            team
              ? "Create hospital staff accounts with dedicated access."
              : "Create a trial, then enrol a participant. Login credentials are generated securely."
          }
        />
      ) : (
        <div className="panel table-scroll">
          <table>
            <thead>
              <tr>
                <th>Name</th>
                <th>Login name</th>
                <th>{team ? "Role" : "Trial"}</th>
                <th>Status</th>
                <th>Access</th>
              </tr>
            </thead>
            <tbody>
              {team
                ? members
                    .filter((m) => m.role !== "participant")
                    .map((m) => (
                      <tr key={m.id}>
                        <td>
                          <strong>{m.full_name}</strong>
                        </td>
                        <td>{m.login_name}</td>
                        <td>
                          <Badge value={m.role} />
                        </td>
                        <td>
                          <Badge value={m.active ? "Active" : "Inactive"} />
                        </td>
                        <td>
                          <div className="table-actions">
                            <button
                              disabled={busy}
                              className="text-btn"
                              onClick={() => void reset(m.id)}
                            >
                              <KeyRound size={14} /> Reset password
                            </button>
                            {m.id !== member?.id && m.active && (
                              <button
                                disabled={busy}
                                className="text-btn danger-text"
                                onClick={() => void deactivate(m.id)}
                              >
                                Deactivate
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))
                : participants.map((p) => (
                    <tr key={p.id}>
                      <td>
                        <strong>{p.clinops_memberships?.full_name}</strong>
                        <small>{p.participant_code}</small>
                      </td>
                      <td>{p.clinops_memberships?.login_name}</td>
                      <td>{p.clinops_trials?.name}</td>
                      <td>
                        <Badge
                          value={
                            p.clinops_memberships?.active
                              ? "Active"
                              : "Inactive"
                          }
                        />
                      </td>
                      <td>
                        <button
                          disabled={busy}
                          className="text-btn"
                          onClick={() =>
                            void reset(
                              p.membership_id || p.clinops_memberships!.id,
                            )
                          }
                        >
                          <KeyRound size={14} /> Reset password
                        </button>
                      </td>
                    </tr>
                  ))}
            </tbody>
          </table>
        </div>
      )}
      {show && (
        <Modal
          title={team ? "Add a team member" : "Enrol a participant"}
          onClose={() => setShow(false)}
        >
          <form onSubmit={create}>
            {!team && !trials.some((t) => t.active) && (
              <div className="remember-note">
                <p>
                  Create an active trial before enrolling a participant.{" "}
                  <Link className="text-link" href="/trials">
                    Go to trials →
                  </Link>
                </p>
              </div>
            )}
            <div className="form-grid">
              <label>
                Full name
                <input
                  required
                  value={form.full_name}
                  onChange={(e) =>
                    setForm({ ...form, full_name: e.target.value })
                  }
                />
              </label>
              <label>
                Assigned login name
                <input
                  required
                  minLength={3}
                  pattern="[a-zA-Z0-9._\-]+"
                  maxLength={40}
                  value={form.login_name}
                  placeholder={team ? "e.g. care.jane" : "e.g. participant.001"}
                  onChange={(e) =>
                    setForm({ ...form, login_name: e.target.value })
                  }
                />
              </label>
              <label>
                Contact email (optional)
                <input
                  type="email"
                  value={form.email}
                  onChange={(e) => setForm({ ...form, email: e.target.value })}
                />
              </label>
              <label>
                Contact phone (optional)
                <input
                  type="tel"
                  placeholder="+234…"
                  value={form.phone}
                  onChange={(e) => setForm({ ...form, phone: e.target.value })}
                />
              </label>
              {team ? (
                <label>
                  Access role
                  <select
                    value={form.role}
                    onChange={(e) => setForm({ ...form, role: e.target.value })}
                  >
                    <option value="staff">Care team staff</option>
                    <option value="admin">Hospital administrator</option>
                  </select>
                </label>
              ) : (
                <>
                  <label>
                    Trial
                    <select
                      required
                      value={form.trial_id}
                      onChange={(e) =>
                        setForm({ ...form, trial_id: e.target.value })
                      }
                    >
                      <option value="">Choose a trial</option>
                      {trials
                        .filter((t) => t.active)
                        .map((t) => (
                          <option key={t.id} value={t.id}>
                            {t.name}
                          </option>
                        ))}
                    </select>
                  </label>
                  <label>
                    Telegram sender ID (optional)
                    <input
                      inputMode="numeric"
                      value={form.telegram_id}
                      onChange={(e) =>
                        setForm({ ...form, telegram_id: e.target.value })
                      }
                    />
                  </label>
                  <label>
                    Preferred language
                    <input
                      value={form.language}
                      onChange={(e) =>
                        setForm({ ...form, language: e.target.value })
                      }
                    />
                  </label>
                </>
              )}
            </div>
            <div className="remember-note">
              <ShieldCheck size={18} />
              <span>
                A temporary password is generated and shown once. The new user
                must replace it on first sign-in.
              </span>
            </div>
            <ErrorBox message={error} />
            <button
              className="btn btn-primary btn-full"
              disabled={busy || (!team && !trials.some((t) => t.active))}
            >
              {busy ? "Creating account…" : "Create account & credentials"}
            </button>
          </form>
        </Modal>
      )}
      {credentials && (
        <Modal
          title="Account credentials"
          onClose={() => {
            setCredentials(null);
            setCopied(false);
          }}
        >
          <p>
            Share these details privately with the account holder. The password
            will not be shown again.
          </p>
          <div className="credentials">
            <label>
              Hospital code<strong>{credentials.hospital_code}</strong>
            </label>
            <label>
              Login name<strong>{credentials.login_name}</strong>
            </label>
            <label>
              Temporary password
              <strong>{credentials.temporary_password}</strong>
            </label>
          </div>
          <button
            className="btn btn-primary btn-full"
            onClick={() =>
              void navigator.clipboard
                .writeText(
                  `Hospital code: ${credentials.hospital_code}\nLogin name: ${credentials.login_name}\nTemporary password: ${credentials.temporary_password}`,
                )
                .then(() => setCopied(true))
                .catch(() =>
                  setError(
                    "Clipboard access is unavailable. Copy the details manually.",
                  ),
                )
            }
          >
            <Copy size={17} />
            {copied ? "Copied" : "Copy credentials"}
          </button>
        </Modal>
      )}
    </Shell>
  );
}
