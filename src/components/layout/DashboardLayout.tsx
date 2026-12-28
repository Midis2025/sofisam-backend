'use client';

import React, { createContext, useContext, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ShieldAlert, ArrowLeft } from 'lucide-react';
import { Sidebar } from './Sidebar';
import { Header } from './Header';
import { AdminUser } from '@/types';

const AdminSessionContext = createContext<AdminUser | null>(null);

export function useAdminSession(): AdminUser | null {
  return useContext(AdminSessionContext);
}

interface DashboardLayoutProps {
  children: React.ReactNode;
  title?: string;
  subtitle?: string;
  fullWidth?: boolean;
  requiredRole?: 'super_admin' | 'admin';
}

export function DashboardLayout({
  children,
  title,
  subtitle,
  fullWidth = false,
  requiredRole = 'admin',
}: DashboardLayoutProps) {
  const router = useRouter();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [admin, setAdmin] = useState<AdminUser | null>(null);
  const [authState, setAuthState] = useState<'loading' | 'authenticated' | 'expired'>('loading');

  useEffect(() => {
    let isMounted = true;

    async function verifyCurrentSession() {
      try {
        const res = await fetch('/api/admin/me', { cache: 'no-store' });
        if (!res.ok) {
          if (isMounted) {
            setAuthState('expired');
            router.replace('/login');
            router.refresh();
          }
          return;
        }
        const data = await res.json();
        if (isMounted && data?.authenticated && data?.admin) {
          if (data.admin.mustChangePassword) {
            router.replace('/change-password');
            return;
          }
          setAdmin(data.admin);
          setAuthState('authenticated');
        } else if (isMounted) {
          setAuthState('expired');
          router.replace('/login');
        }
      } catch {
        if (isMounted) {
          setAuthState('expired');
          router.replace('/login');
        }
      }
    }

    verifyCurrentSession();

    const handleVisibilityOrFocus = () => {
      if (document.visibilityState === 'visible') {
        verifyCurrentSession();
      }
    };

    window.addEventListener('focus', handleVisibilityOrFocus);
    document.addEventListener('visibilitychange', handleVisibilityOrFocus);

    return () => {
      isMounted = false;
      window.removeEventListener('focus', handleVisibilityOrFocus);
      document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
    };
  }, [router]);

  const isAuthorized =
    authState === 'authenticated' &&
    admin !== null &&
    (requiredRole === 'admin' || admin.role === 'super_admin');

  return (
    <AdminSessionContext.Provider value={admin}>
      <div className="min-h-screen bg-[#F6F2EA]">
        {/* Sidebar (Desktop fixed + Mobile drawer) */}
        <Sidebar
          isMobileOpen={mobileOpen}
          onCloseMobile={() => setMobileOpen(false)}
          admin={admin}
        />

        {/* Main Container */}
        <div className="flex flex-1 flex-col lg:pl-64">
          {/* Header */}
          <Header
            onOpenMobileMenu={() => setMobileOpen(true)}
            title={title}
            subtitle={subtitle}
            admin={admin}
          />

          {/* Page Content */}
          <main
            className={`flex-1 w-full mx-auto transition-all ${
              fullWidth
                ? 'p-4 sm:p-6 lg:p-8 max-w-none'
                : 'p-4 md:p-6 lg:p-8 max-w-7xl'
            }`}
          >
            {authState === 'loading' && (
              <div className="flex items-center justify-center py-20 text-xs text-[#66625B]">
                <span className="w-4 h-4 mr-2.5 border-2 border-[#171717] border-t-transparent rounded-full animate-spin" />
                <span>Verifying authorized session...</span>
              </div>
            )}

            {authState === 'expired' && (
              <div className="max-w-md mx-auto my-16 bg-white rounded-2xl border border-[#DED7CA] p-8 text-center shadow-xs">
                <p className="text-sm font-semibold text-[#171717]">Session Expired</p>
                <p className="text-xs text-[#66625B] mt-1.5">
                  Your administrator session is no longer valid. Redirecting to sign in...
                </p>
              </div>
            )}

            {authState === 'authenticated' && !isAuthorized && (
              <div className="max-w-lg mx-auto my-16 bg-white rounded-2xl border border-[#DED7CA] p-8 text-center shadow-xs">
                <div className="w-12 h-12 rounded-full bg-rose-50 text-[#9A3F2C] border border-rose-200 flex items-center justify-center mx-auto mb-4">
                  <ShieldAlert className="w-6 h-6" />
                </div>
                <h2 className="text-base font-bold text-[#171717]">Access Denied</h2>
                <p className="text-xs text-[#66625B] mt-2">
                  This section requires Super Administrator privileges. Your current role ({admin?.role}) does not have permission to view or modify this area.
                </p>
                <Link
                  href="/dashboard"
                  className="inline-flex items-center gap-2 mt-5 px-4 py-2 rounded-lg bg-[#171717] text-white text-xs font-semibold hover:bg-[#2C2A26] transition-colors"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  Return to Dashboard
                </Link>
              </div>
            )}

            {isAuthorized && children}
          </main>
        </div>
      </div>
    </AdminSessionContext.Provider>
  );
}
