import type { Metadata } from "next";
import "./globals.css";
import { AuthProvider } from "@/lib/auth";
export const metadata: Metadata = {
  title: "ClinOps • Connected care",
  description:
    "Your hospital. Your care team. One secure place to report how you feel.",
  icons: { icon: "/clinops-icon.png" },
};
export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body>
        <AuthProvider>{children}</AuthProvider>
      </body>
    </html>
  );
}
