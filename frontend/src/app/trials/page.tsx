"use client";
import { useCallback, useEffect, useState } from "react";
import { FlaskConical, Plus } from "lucide-react";
import { useAuth } from "@/lib/auth";
import { Trial, errorMessage, post, request } from "@/lib/portal";
import { Shell } from "@/components/shell";
import { Badge, Empty, ErrorBox, Modal } from "@/components/ui";
export default function Trials() {
  const { member } = useAuth();
  const [data, setData] = useState<Trial[]>([]);
  const [show, setShow] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({
    name: "",
    drug_name: "",
    protocol_reference: "",
  });
  const load = useCallback(async () => {
    if (!member || member.must_change_password) return;
    try {
      setData((await request<{ data: Trial[] }>("/trials")).data);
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
      await post("/trials", form);
      setShow(false);
      setForm({ name: "", drug_name: "", protocol_reference: "" });
      await load();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Shell
      title="Your hospital’s trials"
      description="Keep participant enrolment and safety reporting connected to the right study."
    >
      <div className="toolbar">
        <span>{data.length} trials</span>
        {member?.role === "admin" && (
          <button className="btn btn-primary" onClick={() => setShow(true)}>
            <Plus size={17} /> Create trial
          </button>
        )}
      </div>
      <ErrorBox message={error} />
      {!data.length ? (
        <Empty
          title="Start with a trial"
          description="Create a study to enrol participants and collect their reports."
        />
      ) : (
        <div className="trial-grid">
          {data.map((t) => (
            <section className="panel trial-card" key={t.id}>
              <span className="large-icon">
                <FlaskConical />
              </span>
              <Badge value={t.active ? "Active" : "Inactive"} />
              <h2>{t.name}</h2>
              <p>{t.drug_name || "Study drug not specified"}</p>
              <div className="trial-reference">
                <span>PROTOCOL REFERENCE</span>
                <p>{t.protocol_reference || "No reference recorded"}</p>
              </div>
            </section>
          ))}
        </div>
      )}
      {show && (
        <Modal title="Create a trial" onClose={() => setShow(false)}>
          <form onSubmit={create}>
            <label>
              Trial name
              <input
                required
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
              />
            </label>
            <label>
              Study drug
              <input
                value={form.drug_name}
                onChange={(e) =>
                  setForm({ ...form, drug_name: e.target.value })
                }
              />
            </label>
            <label>
              Protocol reference / version
              <input
                value={form.protocol_reference}
                onChange={(e) =>
                  setForm({ ...form, protocol_reference: e.target.value })
                }
              />
            </label>
            <ErrorBox message={error} />
            <button disabled={busy} className="btn btn-primary btn-full">
              {busy ? "Creating…" : "Create trial"}
            </button>
          </form>
        </Modal>
      )}
    </Shell>
  );
}
