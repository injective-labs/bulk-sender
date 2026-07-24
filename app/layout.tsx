import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "INJ BATCH — Injective EVM 批量发送",
  description:
    "在 Injective EVM 上一笔向多个地址发送 INJ，自动识别并转换 inj1 Cosmos 地址。",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="zh-CN">
      <body>{children}</body>
    </html>
  );
}
