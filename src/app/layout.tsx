import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Médéré Marketing Hub",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="fr">
      <body>{children}</body>
    </html>
  );
}
