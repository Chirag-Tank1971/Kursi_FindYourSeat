import type { Metadata } from 'next';
import './styles.css';

export const metadata: Metadata = {
  title: 'Kursi | Find your seat',
  description: 'A seat booking demo built for the rush.',
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="en"><body>{children}</body></html>;
}
