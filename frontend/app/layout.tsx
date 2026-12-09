import type { Metadata } from 'next';
import { Big_Shoulders, Schibsted_Grotesk } from 'next/font/google';
import './styles.css';

// Display: tall, condensed lettering in the spirit of a cinema marquee.
const marquee = Big_Shoulders({ subsets: ['latin'], weight: ['600', '800'], variable: '--font-marquee', display: 'swap', adjustFontFallback: false });
// Text: a sturdy grotesk that stays readable small, on dark backgrounds.
const text = Schibsted_Grotesk({ subsets: ['latin'], weight: ['400', '500', '600', '700'], variable: '--font-text', display: 'swap' });

export const metadata: Metadata = {
  title: 'Kursi | Find your seat',
  description: 'See the screen from any seat before you book it.',
  icons: { icon: '/kursi-mark.svg' },
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="en" className={`${marquee.variable} ${text.variable}`}><body>{children}</body></html>;
}
