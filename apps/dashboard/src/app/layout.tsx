import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'QA Platform — Local-First Quality Engineering Workspace',
  description: 'Site-wide discovery, technical audits, findings lifecycle, and targeted retests.',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen antialiased">{children}</body>
    </html>
  );
}
