export const dynamic = 'force-dynamic';

import { ReactNode } from 'react';
import AdminLayoutClient from './admin-layout-client';

export default function AdminRootLayout({ children }: { children: ReactNode }) {
  return <AdminLayoutClient>{children}</AdminLayoutClient>;
}
