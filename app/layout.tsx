import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Football — 2026/27",
  description: "Football statistics and educational Poisson and Dixon–Coles models.",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="en"><body style={{ margin: 0, background: "#090909" }}>{children}</body></html>;
}
