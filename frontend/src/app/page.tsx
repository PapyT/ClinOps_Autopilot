"use client";
import Link from "next/link";
import { useEffect } from "react";
import { useRouter } from "next/navigation";
import {
  ArrowRight,
  Building2,
  ShieldCheck,
  HeartPulse,
  MessageCircle,
  LockKeyhole,
  Mic,
  Video,
} from "lucide-react";
import { useAuth } from "@/lib/auth";
import { Brand } from "@/components/ui";

export default function Landing() {
  const { hospital, loading } = useAuth();
  const router = useRouter();
  useEffect(() => {
    if (!loading && hospital) router.replace("/login");
  }, [hospital, loading, router]);
  return (
    <div className="entry landing">
      <header className="entry-header">
        <Brand />
        <nav className="landing-nav" aria-label="Main navigation">
          <a href="#how-it-works">How it works</a>
          <Link href="/hospital" className="text-link">
            Hospital access <ArrowRight size={16} />
          </Link>
        </nav>
      </header>
      <main>
        <section className="entry-grid landing-hero">
          <div className="entry-story">
            <p className="eyebrow">CONNECTED CLINICAL TRIAL CARE</p>
            <h1>
              ClinOps
              <br />
              <em>Autopilot.</em>
            </h1>
            <h2 className="landing-tagline">
              Your care team. One secure connection.
            </h2>
            <p className="entry-description">
              Share how you feel during your trial, in your own words. Send a
              message or a recording directly to your hospital, and keep every
              update in one private place.
            </p>
            <div className="landing-actions">
              <Link href="/hospital" className="btn btn-primary">
                Enter hospital code <ArrowRight size={18} />
              </Link>
              <a href="#how-it-works" className="text-btn">
                See how it works
              </a>
            </div>
            <div className="trust-line">
              <ShieldCheck size={18} />
              <span>
                Individual accounts. Hospital-specific access. Human care.
              </span>
            </div>
          </div>
          <div className="landing-visual">
            <div className="entry-art" aria-hidden="true">
              <div className="art-orbit" />
              <div className="art-heart">
                <HeartPulse size={58} />
              </div>
              <div className="art-card art-card-one">
                <MessageCircle size={22} />
                <span>
                  Every report matters.
                  <small>Text, voice, photos & video</small>
                </span>
              </div>
              <div className="art-card art-card-two">
                <span className="status-dot" />
                <span>Connected to your care team</span>
              </div>
            </div>
            <div className="landing-media">
              <span>
                <MessageCircle size={17} /> Text
              </span>
              <span>
                <Mic size={17} /> Voice
              </span>
              <span>
                <Video size={17} /> Video
              </span>
              <span>
                <LockKeyhole size={17} /> Private files
              </span>
            </div>
          </div>
        </section>
        <section id="how-it-works" className="landing-how">
          <p className="eyebrow">A SIMPLE WAY TO STAY CONNECTED</p>
          <h2>From your hospital to your care team.</h2>
          <ol className="landing-steps">
            <li>
              <span className="landing-step-number">01</span>
              <Building2 size={24} />
              <h3>Enter your hospital code</h3>
              <p>
                Use the code provided by your hospital or research organisation
                to load its information.
              </p>
            </li>
            <li>
              <span className="landing-step-number">02</span>
              <LockKeyhole size={24} />
              <h3>Sign in to your account</h3>
              <p>
                Your care team provides your login details. Replace your
                temporary password on your first visit.
              </p>
            </li>
            <li>
              <span className="landing-step-number">03</span>
              <MessageCircle size={24} />
              <h3>Share an update</h3>
              <p>
                Write, record or attach a report. Your hospital’s care team can
                review it and reply in your portal.
              </p>
            </li>
          </ol>
          <p className="landing-return">
            We remember your hospital on this device, so you can sign in
            directly next time.
          </p>
        </section>
      </main>
      <footer className="entry-footer">
        ClinOps Autopilot • Nexatria Technologies
        <span>Built around people. Designed for care.</span>
      </footer>
    </div>
  );
}
