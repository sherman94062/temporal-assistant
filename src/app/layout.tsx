import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'Temporal Workflow Assistant',
  description:
    'AI-powered tool to explain, visualize, and debug Temporal workflows — powered by Claude Opus 4.6',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className="h-full">
      <body className="h-full bg-[#0d0d14] text-gray-200 antialiased">{children}</body>
    </html>
  );
}
