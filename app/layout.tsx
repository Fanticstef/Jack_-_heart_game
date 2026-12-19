import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Jack of Hearts | Solitary Confinement",
  description: "A multiplayer game of bluffing and deduction.",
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
