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
  Hospital,
  Member,
  Participant,
  HOSPITAL_KEY,
  supabase,
  request,
  errorMessage,
} from "./portal";

interface Context {
  hospital: Hospital | null;
  member: Member | null;
  participant: Participant | null;
  session: Session | null;
  loading: boolean;
  error: string;
  remember: (h: Hospital) => void;
  forget: () => Promise<void>;
  signIn: (identifier: string, password: string) => Promise<void>;
  signOut: () => Promise<void>;
  refresh: () => Promise<void>;
}
const Auth = createContext<Context | null>(null);
export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [hospital, setHospital] = useState<Hospital | null>(null);
  const [member, setMember] = useState<Member | null>(null);
  const [participant, setParticipant] = useState<Participant | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const generation = useRef(0);
  const hospitalRef = useRef<Hospital | null>(null);
  const remember = useCallback((h: Hospital) => {
    localStorage.setItem(
      HOSPITAL_KEY,
      JSON.stringify({ id: h.id, entry_code: h.entry_code }),
    );
    hospitalRef.current = h;
    setHospital(h);
  }, []);
  const signOut = useCallback(async () => {
    generation.current++;
    setSession(null);
    setMember(null);
    setParticipant(null);
    await supabase.auth.signOut();
  }, []);
  const refresh = useCallback(async () => {
    if (!hospitalRef.current) return;
    const current = ++generation.current;
    const me = await request<{
      hospital: Hospital;
      membership: Member;
      participant: Participant | null;
    }>("/me", {}, hospitalRef.current.id);
    if (generation.current !== current) return;
    remember(me.hospital);
    setMember(me.membership);
    setParticipant(me.participant);
    setError("");
  }, [remember]);
  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const saved = JSON.parse(localStorage.getItem(HOSPITAL_KEY) || "null");
        if (saved?.entry_code) {
          const h = await request<Hospital>(
            `/hospital/${encodeURIComponent(saved.entry_code)}`,
          );
          if (!cancelled) remember(h);
        }
      } catch (e) {
        if (!cancelled) {
          setError(errorMessage(e));
          localStorage.removeItem(HOSPITAL_KEY);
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
    if (!hospital) throw new Error("Select your hospital first");
    const tokens = await request<{
      access_token: string;
      refresh_token: string;
    }>(
      "/login",
      {
        method: "POST",
        body: JSON.stringify({
          hospital_id: hospital.id,
          identifier,
          password,
        }),
      },
      hospital.id,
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
    localStorage.removeItem(HOSPITAL_KEY);
    hospitalRef.current = null;
    setHospital(null);
    setError("");
  }
  return (
    <Auth.Provider
      value={{
        hospital,
        member,
        participant,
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
