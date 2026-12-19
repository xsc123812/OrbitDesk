import type { Metadata } from "next";
import "./globals.css";
import "./orbit.css";

export const metadata: Metadata = {
  title: "OrbitDesk · 星协作",
  description: "IM-first multi-agent collaboration workspace"
};

export default function RootLayout({
  children
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="zh-CN">
      <body>{children}</body>
    </html>
  );
}
