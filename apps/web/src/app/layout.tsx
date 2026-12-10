import type { Metadata } from 'next';
import React from 'react';

import './globals.css';

export const metadata: Metadata = {
  title: 'MediTrack — Medication reminders, gently on time',
  description:
    'MediTrack helps you remember medications with offline-friendly reminders, simple dose tracking, and privacy-first storage.',
  icons: { icon: '/favicon.svg' },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
