"use client";
import { useCallback, useEffect, useState } from "react";
import {
  Mail,
  MessageCircle,
  Phone,
  Send,
  Plus,
  Plug,
  Copy,
} from "lucide-react";
import { useAuth } from "@/lib/auth";
import { BASE, Integration, errorMessage, post, request } from "@/lib/portal";
import { Shell } from "@/components/shell";
import { Badge, Empty, ErrorBox, Modal } from "@/components/ui";
const icons = {
  email: Mail,
  whatsapp: MessageCircle,
  sms: MessageCircle,
  telegram: Send,
  voice: Phone,
};
export default function Integrations() {
  const { member, hospital } = useAuth();
  const [data, setData] = useState<Integration[]>([]);
  const [show, setShow] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({
    provider: "email",
    label: "",
    secret_env: "",
    account_identifier: "",
    enabled: false,
  });
  const load = useCallback(async () => {
    if (member?.role !== "admin" || member.must_change_password) return;
    try {
      setData((await request<{ data: Integration[] }>("/integrations")).data);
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
    try {
      await post("/integrations", form);
      setShow(false);
      await load();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  async function toggle(id: string) {
    try {
      await post(`/integrations/${id}/toggle`);
      await load();
    } catch (e) {
      setError(errorMessage(e));
    }
  }
  return (
    <Shell
      title="Connected reporting channels"
      description="Direct reporting comes first. Bring your existing channels into the same hospital inbox."
    >
      <div className="integration-intro">
        <Plug size={24} />
        <div>
          <h3>One hospital. One reporting history.</h3>
          <p>
            Each connector has its own authenticated endpoint. External reports
            are saved before analysis; unmatched senders stay available for
            staff review.
          </p>
        </div>
      </div>
      <div className="toolbar">
        <span>{data.length} configured channels</span>
        <button
          className="btn btn-primary"
          onClick={() => {
            setForm({
              ...form,
              secret_env: `CLINOPS_${hospital?.id.replaceAll("-", "").toUpperCase()}_${form.provider.toUpperCase()}`,
            });
            setShow(true);
          }}
        >
          <Plus size={17} /> Add channel
        </button>
      </div>
      <ErrorBox message={error} />
      {!data.length ? (
        <Empty
          title="Connect when you’re ready"
          description="Participants can report directly in their portal. Add external channels to support existing workflows."
        />
      ) : (
        <div className="integration-grid">
          {data.map((i) => {
            const Icon = icons[i.provider as keyof typeof icons];
            return (
              <section className="panel integration-card" key={i.id}>
                <div className="section-heading">
                  <span className="large-icon">
                    <Icon />
                  </span>
                  <Badge
                    value={
                      i.enabled
                        ? "Enabled"
                        : i.configured
                          ? "Ready"
                          : "Needs configuration"
                    }
                  />
                </div>
                <h2>{i.label}</h2>
                <p className="small-muted">
                  {i.provider.toUpperCase()} • Hospital-specific connection
                </p>
                <label>Receiving endpoint</label>
                <div className="endpoint">
                  <code>
                    {BASE}/api/v2/inbound/{i.id}
                  </code>
                  <button
                    className="icon-btn"
                    aria-label="Copy receiving endpoint"
                    onClick={() =>
                      void navigator.clipboard
                        .writeText(`${BASE}/api/v2/inbound/${i.id}`)
                        .catch(() => setError("Copy the endpoint manually."))
                    }
                  >
                    <Copy size={16} />
                  </button>
                </div>
                <p className="small-muted">
                  Server secret reference: <code>{i.secret_env}</code>
                </p>
                <button
                  className="btn btn-outline btn-full"
                  onClick={() => void toggle(i.id)}
                >
                  {i.enabled ? "Disable channel" : "Enable channel"}
                </button>
              </section>
            );
          })}
        </div>
      )}
      {show && (
        <Modal title="Add a reporting channel" onClose={() => setShow(false)}>
          <form onSubmit={create}>
            <label>
              Channel
              <select
                value={form.provider}
                onChange={(e) =>
                  setForm({
                    ...form,
                    provider: e.target.value,
                    secret_env: `CLINOPS_${hospital?.id.replaceAll("-", "").toUpperCase()}_${e.target.value.toUpperCase()}`,
                  })
                }
              >
                {Object.keys(icons).map((k) => (
                  <option key={k} value={k}>
                    {k}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Connection name
              <input
                required
                value={form.label}
                onChange={(e) => setForm({ ...form, label: e.target.value })}
                placeholder="e.g. Research team inbox"
              />
            </label>
            <label>
              Server secret reference
              <input
                required
                value={form.secret_env}
                onChange={(e) =>
                  setForm({ ...form, secret_env: e.target.value })
                }
              />
            </label>
            <label>
              Provider account identifier
              <input
                value={form.account_identifier}
                onChange={(e) =>
                  setForm({ ...form, account_identifier: e.target.value })
                }
                placeholder="WhatsApp phone number ID, where applicable"
              />
            </label>
            <div className="remember-note">
              <p>
                Provision the secret in the backend environment, then enable
                this connection. WhatsApp uses native signed webhooks. Other
                channels use the authenticated gateway envelope documented in
                the repository.
              </p>
            </div>
            <ErrorBox message={error} />
            <button disabled={busy} className="btn btn-primary btn-full">
              {busy ? "Saving…" : "Save connection"}
            </button>
          </form>
        </Modal>
      )}
    </Shell>
  );
}
