import './globals.css';
import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import PwaRegister from './pwa-register';

export const metadata: Metadata = {
  title: 'BaBuLo Play',
  description: 'Streaming, distribuição e promoção musical',
  applicationName: 'BaBuLo Play',
  manifest: '/manifest.webmanifest',
  appleWebApp: {
    capable: true,
    title: 'BaBuLo Play',
    statusBarStyle: 'black-translucent',
  },
  icons: {
    icon: [
      { url: '/icon-192.png', sizes: '192x192', type: 'image/png' },
      { url: '/icon-512.png', sizes: '512x512', type: 'image/png' },
    ],
    apple: [{ url: '/icon-192.png', sizes: '192x192', type: 'image/png' }],
  },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: '#0a0a0e',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="pt-AO">
      <body>
        <PwaRegister />
        {children}
      </body>
    </html>
  );
}
