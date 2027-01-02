'use client';

import { useEffect } from 'react';

export default function PwaRegister() {
  useEffect(() => {
    if ('serviceWorker' in navigator && window.isSecureContext) {
      window.addEventListener('load', () => {
        navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch((error) => {
          console.error('BaBuLo Play: não foi possível registar o Service Worker.', error);
        });
      }, { once: true });
    }
  }, []);

  return null;
}
