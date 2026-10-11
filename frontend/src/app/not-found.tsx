import Link from "next/link";
export default function NotFound() {
  return (
    <div className="center-page">
      <section className="panel password-panel">
        <h1>Page not found</h1>
        <p>Return to your hospital workspace to continue.</p>
        <Link href="/" className="btn btn-primary">
          Open hospital workspace
        </Link>
      </section>
    </div>
  );
}
