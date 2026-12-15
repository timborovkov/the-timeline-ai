import { preload } from 'react-dom';

/* Public pages set headings in Bricolage Grotesque and text in Inter; the faces
   are declared in public-site.module.css. They are preloaded from the public
   canvas rather than the root layout so the signed-in app, which stays on
   Switzer, never fetches them. */
const PUBLIC_FONT_FILES = [
  '/fonts/bricolage-grotesque/BricolageGrotesque-Variable.woff2',
  '/fonts/inter/Inter-Variable.woff2',
];

export function preloadPublicFonts() {
  for (const href of PUBLIC_FONT_FILES) {
    preload(href, { as: 'font', type: 'font/woff2', crossOrigin: 'anonymous' });
  }
}
