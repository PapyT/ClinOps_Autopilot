"use client";
import {
  createContext,
  useContext,
  useEffect,
  useState,
  useCallback,
  useRef,
} from "react";
import type { Session } from "@supabase/supabase-js";
import {
  Organisation,
  ResearchSite,
  Member,
  Participant,
  ORGANISATION_KEY,
  supabase,
  request,
  errorMessage,
} from "./portal";

interface Context {
  organisation: Organisation | null;
  member: Member | null;
  participant: Participant | null;
  site: ResearchSite | null;
  session: Session | null;
  loading: boolean;
  error: string;
  remember: (h: Organisation) => void;
  forget: () => Promise<void>;
  signIn: (identifier: string, password: string) => Promise<void>;
  signOut: () => Promise<void>;
  refresh: () => Promise<void>;
}
const Auth = createContext<Context | null>(null);
export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [organisation, setOrganisation] = useState<Organisation | null>(null);
  const [member, setMember] = useState<Member | null>(null);
  const [participant, setParticipant] = useState<Participant | null>(null);
  const [site, setSite] = useState<ResearchSite | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const generation = useRef(0);
  const organisationRef = useRef<Organisation | null>(null);
  const remember = useCallback((h: Organisation) => {
    localStorage.setItem(
      ORGANISATION_KEY,
      JSON.stringify({ id: h.id, entry_code: h.entry_code }),
    );
    organisationRef.current = h;
    setOrganisation(h);
  }, []);
  const signOut = useCallback(async () => {
    generation.current++;
    setSession(null);
    setMember(null);
    setParticipant(null);
    setSite(null);
    await supabase.auth.signOut();
  }, []);
  const refresh = useCallback(async () => {
    if (!organisationRef.current) return;
    const current = ++generation.current;
    const me = await request<{
      organisation: Organisation;
      membership: Member;
      participant: Participant | null;
      site: ResearchSite | null;
      site_ids: string[];
    }>("/me", {}, organisationRef.current.id);
    if (generation.current !== current) return;
    remember(me.organisation);
    setMember({ ...me.membership, site_ids: me.site_ids });
    setSite(me.site);
    setParticipant(me.participant);
    setError("");
  }, [remember]);
  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const saved = JSON.parse(
          localStorage.getItem(ORGANISATION_KEY) ||
            localStorage.getItem("clinops.hospital.v2") ||
            "null",
        );
        if (saved?.entry_code) {
          const h = await request<Organisation>(
            `/organisation/${encodeURIComponent(saved.entry_code)}`,
          );
          if (!cancelled) remember(h);
        }
      } catch (e) {
        if (!cancelled) {
          setError(errorMessage(e));
          localStorage.removeItem(ORGANISATION_KEY);
          localStorage.removeItem("clinops.hospital.v2");
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    load();
    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, newSession) => {
      setSession(newSession);
      if (!newSession) {
        generation.current++;
        setMember(null);
        setParticipant(null);
      }
    });
    return () => {
      cancelled = true;
      subscription.unsubscribe();
    };
  }, [remember]);
  useEffect(() => {
    if (!session) return;
    // Lock after 15 minutes without activity and after 2 minutes away from the tab.
    let lastActivity = Date.now();
    let hiddenAt = 0;
    const activity = () => {
      lastActivity = Date.now();
    };
    const visibility = () => {
      if (document.hidden) hiddenAt = Date.now();
      else if (hiddenAt && Date.now() - hiddenAt > 120000) void signOut();
    };
    const timer = setInterval(() => {
      if (Date.now() - lastActivity > 900000) void signOut();
    }, 30000);
    window.addEventListener("pointerdown", activity, { passive: true });
    window.addEventListener("keydown", activity);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      clearInterval(timer);
      window.removeEventListener("pointerdown", activity);
      window.removeEventListener("keydown", activity);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [session, signOut]);
  async function signIn(identifier: string, password: string) {
    if (!organisation) throw new Error("Select your organisation first");
    const tokens = await request<{
      access_token: string;
      refresh_token: string;
    }>(
      "/login",
      {
        method: "POST",
        body: JSON.stringify({
          organisation_id: organisation.id,
          identifier,
          password,
        }),
      },
      organisation.id,
    );
    const { error } = await supabase.auth.setSession(tokens);
    if (error) throw error;
    try {
      await refresh();
    } catch (e) {
      await signOut();
      throw e;
    }
  }
  async function forget() {
    await signOut();
    localStorage.removeItem(ORGANISATION_KEY);
    localStorage.removeItem("clinops.hospital.v2");
    organisationRef.current = null;
    setOrganisation(null);
    setError("");
  }
  return (
    <Auth.Provider
      value={{
        organisation,
        member,
        participant,
        site,
        session,
        loading,
        error,
        remember,
        forget,
        signIn,
        signOut,
        refresh,
      }}
    >
      {children}
    </Auth.Provider>
  );
}
export function useAuth() {
  const value = useContext(Auth);
  if (!value) throw new Error("Auth provider missing");
  return value;
}
