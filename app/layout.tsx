import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "INJ BATCH — Injective EVM Multisender",
  description:
    "Send native INJ to multiple recipients in one transaction. Automatically detects and converts inj1 Cosmos addresses.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
