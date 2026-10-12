"use client";
import { GuidanceLibrary } from "@/components/guidance-library";
import { useState } from "react";
import { Building2, Copy, ShieldCheck } from "lucide-react";
import { useAuth } from "@/lib/auth";
import { Hospital, errorMessage, post, request } from "@/lib/portal";
import { Shell } from "@/components/shell";
import { ErrorBox, Modal, Loading } from "@/components/ui";
export default function Settings() {
  const { hospital } = useAuth();
  return hospital ? (
    <SettingsForm key={hospital.id} initial={hospital} />
  ) : (
    <Loading />
  );
}
function SettingsForm({ initial }: { initial: Hospital }) {
  const { hospital, refresh } = useAuth();
  const [form, setForm] = useState({
    name: initial.name,
    city: initial.city,
    support_phone: initial.support_phone,
    support_email: initial.support_email,
    emergency_message: initial.emergency_message,
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [rotate, setRotate] = useState(false);
  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await request("/hospital", {
        method: "PATCH",
        body: JSON.stringify(form),
      });
      await refresh();
      setNotice("Hospital details saved.");
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  async function rotateCode() {
    setBusy(true);
    try {
      await post<Hospital>("/hospital/rotate-code");
      await refresh();
      setRotate(false);
      setNotice("Hospital code changed. Share the new code with users.");
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Shell
      title="Hospital settings"
      description="The identity and care information participants see when they arrive."
    >
      <div className="settings-grid">
        <section className="panel settings-panel">
          <h2>
            <Building2 size={21} /> Hospital profile
          </h2>
          <form onSubmit={save}>
            <label>
              Hospital / organisation name
              <input
                required
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
              />
            </label>
            <label>
              City / location
              <input
                value={form.city}
                onChange={(e) => setForm({ ...form, city: e.target.value })}
              />
            </label>
            <div className="form-grid">
              <label>
                Care team phone
                <input
                  type="tel"
                  value={form.support_phone}
                  onChange={(e) =>
                    setForm({ ...form, support_phone: e.target.value })
                  }
                />
              </label>
              <label>
                Care team email
                <input
                  type="email"
                  value={form.support_email}
                  onChange={(e) =>
                    setForm({ ...form, support_email: e.target.value })
                  }
                />
              </label>
            </div>
            <label>
              Urgent-help message
              <textarea
                required
                minLength={10}
                rows={4}
                value={form.emergency_message}
                onChange={(e) =>
                  setForm({ ...form, emergency_message: e.target.value })
                }
              />
            </label>
            <ErrorBox message={error} />
            {notice && (
              <div className="success" role="status">
                {notice}
              </div>
            )}
            <button className="btn btn-primary" disabled={busy}>
              {busy ? "Saving…" : "Save hospital details"}
            </button>
          </form>
        </section>
        <section className="panel code-panel">
          <ShieldCheck size={26} />
          <h2>Your hospital entry code</h2>
          <p>
            This selects your hospital. Every person still needs their own
            account to access the workspace.
          </p>
          <div className="hospital-code">{hospital?.entry_code}</div>
          <button
            className="btn btn-outline btn-full"
            onClick={() =>
              void navigator.clipboard
                .writeText(hospital?.entry_code || "")
                .then(() => setNotice("Code copied."))
                .catch(() => setError("Copy the code manually."))
            }
          >
            <Copy size={16} /> Copy code
          </button>
          <button className="text-btn" onClick={() => setRotate(true)}>
            Generate a new code
          </button>
        </section>
      </div>
      {rotate && (
        <Modal
          title="Change hospital entry code?"
          onClose={() => setRotate(false)}
        >
          <p>
            People whose device remembers the previous code will need to enter
            the new code on their next visit. Existing accounts and reports stay
            connected to this hospital.
          </p>
          <button
            className="btn btn-primary btn-full"
            disabled={busy}
            onClick={() => void rotateCode()}
          >
            Generate new code
          </button>
        </Modal>
      )}
      <GuidanceLibrary />
    </Shell>
  );
}
