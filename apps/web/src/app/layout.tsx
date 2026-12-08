import type { Metadata, Viewport } from 'next';
import localFont from 'next/font/local';
import Script from 'next/script';
import type { ReactNode } from 'react';

import { PublicAnalyticsBoundary } from '@/components/public-analytics';
import { SupportEmailProvider } from '@/components/support-email-provider';
import { ThemeProvider } from '@/components/theme-provider';
import { Toaster } from '@/components/ui/sonner';
import { PRODUCT_POSITIONING } from '@/lib/product-positioning';
import { appleWebApp, pwaViewport } from '@/lib/pwa-splash';
import { SIDEBAR_PREFERENCE_BOOTSTRAP } from '@/lib/sidebar-preference';
import { getSiteUrl } from '@/lib/site-url';

import './globals.css';

const switzer = localFont({
  variable: '--font-switzer',
  display: 'swap',
  preload: true,
  src: [
    {
      path: '../../public/fonts/switzer/Switzer-Variable.woff2',
      weight: '100 900',
      style: 'normal',
    },
    {
      path: '../../public/fonts/switzer/Switzer-VariableItalic.woff2',
      weight: '100 900',
      style: 'italic',
    },
  ],
});

const commitMono = localFont({
  variable: '--font-commit-mono',
  display: 'swap',
  preload: true,
  src: [
    {
      path: '../../public/fonts/commit-mono/CommitMono-400-Regular.woff2',
      weight: '400',
      style: 'normal',
    },
    {
      path: '../../public/fonts/commit-mono/CommitMono-400-Italic.woff2',
      weight: '400',
      style: 'italic',
    },
    {
      path: '../../public/fonts/commit-mono/CommitMono-700-Regular.woff2',
      weight: '700',
      style: 'normal',
    },
  ],
});

export const metadata: Metadata = {
  metadataBase: new URL(getSiteUrl()),
  title: {
    default: `${PRODUCT_POSITIONING.title} · The Timeline`,
    template: '%s · The Timeline',
  },
  description: PRODUCT_POSITIONING.description,
  keywords: [
    'shared work memory',
    'team memory for AI agents',
    'team daily log',
    'communication trail',
    'internal project context',
    'cited answers',
    'meeting transcript search',
    'project status AI',
  ],
  applicationName: 'The Timeline',
  authors: [{ name: 'The Timeline' }],
  creator: 'The Timeline',
  publisher: 'The Timeline',
  category: 'Business software',
  formatDetection: { telephone: false, email: false, address: false },
  manifest: '/manifest.webmanifest',
  icons: {
    icon: [
      { url: '/icon.svg', type: 'image/svg+xml' },
      { url: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
    ],
    apple: [{ url: '/apple-touch-icon.png', sizes: '180x180', type: 'image/png' }],
  },
  appleWebApp,
  openGraph: {
    title: `${PRODUCT_POSITIONING.title} · The Timeline`,
    description: PRODUCT_POSITIONING.description,
    siteName: 'The Timeline',
    images: [
      {
        url: '/opengraph-image',
        width: 1200,
        height: 630,
        alt: PRODUCT_POSITIONING.socialAlt,
      },
    ],
    locale: 'en_US',
    type: 'website',
  },
  twitter: {
    card: 'summary_large_image',
    title: `${PRODUCT_POSITIONING.title} · The Timeline`,
    description: PRODUCT_POSITIONING.description,
    images: ['/twitter-image'],
  },
};

export const viewport: Viewport = pwaViewport;

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html
      lang="en"
      className={`${switzer.variable} ${commitMono.variable}`}
      suppressHydrationWarning
    >
      <head>
        <link
          rel="preload"
          href="/fonts/switzer/Switzer-Variable.woff2"
          as="font"
          type="font/woff2"
          crossOrigin="anonymous"
        />
        <link
          rel="preload"
          href="/fonts/switzer/Switzer-VariableItalic.woff2"
          as="font"
          type="font/woff2"
          crossOrigin="anonymous"
        />
      </head>
      <body
        className="min-h-screen bg-background text-foreground antialiased"
        data-task-categories-enabled="true"
      >
        <Script id="sidebar-preference" strategy="beforeInteractive">
          {SIDEBAR_PREFERENCE_BOOTSTRAP}
        </Script>
        <ThemeProvider>
          <SupportEmailProvider>
            <PublicAnalyticsBoundary>{children}</PublicAnalyticsBoundary>
          </SupportEmailProvider>
          <Toaster />
        </ThemeProvider>
      </body>
    </html>
  );
}
