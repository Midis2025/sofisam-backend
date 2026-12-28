'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  ShieldCheck,
  Lock,
  Eye,
  EyeOff,
  AlertCircle,
  CheckCircle2,
  Check,
  X,
  LogOut,
  ArrowRight,
} from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';

export default function ChangePasswordPage() {
  const router = useRouter();

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');

  const [showCurrent, setShowCurrent] = useState(false);
  const [showNew, setShowNew] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);

  const [checkingSession, setCheckingSession] = useState(true);
  const [adminEmail, setAdminEmail] = useState('');
  const [mustChange, setMustChange] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);

  useEffect(() => {
    let mounted = true;
    async function checkSession() {
      try {
        const res = await fetch('/api/admin/me', { cache: 'no-store' });
        if (!res.ok) {
          if (mounted) router.replace('/login');
          return;
        }
        const data = await res.json();
        if (mounted && data?.admin) {
          setAdminEmail(data.admin.email || '');
          setMustChange(Boolean(data.admin.mustChangePassword));
        }
      } catch {
        if (mounted) router.replace('/login');
      } finally {
        if (mounted) setCheckingSession(false);
      }
    }
    checkSession();
    return () => {
      mounted = false;
    };
  }, [router]);

  const criteria = useMemo(
    () => ({
      length: newPassword.length >= 8,
      upper: /[A-Z]/.test(newPassword),
      lower: /[a-z]/.test(newPassword),
      number: /[0-9]/.test(newPassword),
    }),
    [newPassword]
  );

  const strengthScore = useMemo(() => {
    let score = 0;
    if (criteria.length) score += 1;
    if (criteria.upper) score += 1;
    if (criteria.lower) score += 1;
    if (criteria.number) score += 1;
    return score;
  }, [criteria]);

  const passwordsMatch = !confirmPassword || newPassword === confirmPassword;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (newPassword !== confirmPassword) {
      setError('New passwords do not match.');
      return;
    }
    if (strengthScore < 4) {
      setError('New password must meet all 4 institutional complexity requirements.');
      return;
    }

    setIsLoading(true);
    try {
      const res = await fetch('/api/admin/change-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ currentPassword, newPassword, confirmPassword }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Failed to update password.');
      }
      setSuccess(true);
      setTimeout(() => {
        router.push('/dashboard');
        router.refresh();
      }, 1200);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'An unexpected error occurred.');
    } finally {
      setIsLoading(false);
    }
  };

  const handleLogout = async () => {
    try {
      await fetch('/api/admin/logout', { method: 'POST' });
    } catch {
      // Redirect regardless
    }
    router.replace('/login');
    router.refresh();
  };

  if (checkingSession) {
    return (
      <div className="min-h-screen bg-[#F6F2EA] flex items-center justify-center p-4 text-xs text-[#66625B]">
        <span className="w-4 h-4 mr-2.5 border-2 border-[#171717] border-t-transparent rounded-full animate-spin" />
        <span>Verifying session...</span>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#F6F2EA] flex flex-col justify-center items-center p-4 py-12">
      <div className="w-full max-w-md">
        <div className="text-center mb-6">
          <div className="flex justify-center mb-3">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src="https://sofisam-seven.vercel.app/logo-dark.png"
              alt="SOFISAM"
              className="h-11 sm:h-12 w-auto object-contain"
            />
          </div>
          <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[#C7A46A]/10 border border-[#C7A46A]/30 text-[#7A5D33] text-[11px] font-semibold mt-2">
            <ShieldCheck className="w-3.5 h-3.5 text-[#C7A46A]" />
            {mustChange ? 'Mandatory Initial Password Update' : 'Update Account Password'}
          </div>
        </div>

        <div className="bg-white rounded-2xl border border-[#DED7CA] p-6 sm:p-8 shadow-[0_10px_35px_rgba(40,30,15,0.06)]">
          <div className="mb-5 pb-4 border-b border-[#DED7CA]">
            <h1 className="text-base font-bold text-[#171717]">Set New Password</h1>
            <p className="text-xs text-[#66625B] mt-1">
              {mustChange
                ? `Signed in as ${adminEmail}. Please replace your temporary password before accessing the CRM.`
                : `Signed in as ${adminEmail}. Updating your password will invalidate prior active sessions.`}
            </p>
          </div>

          {error && (
            <div className="mb-4 p-3 rounded-xl bg-rose-50 border border-rose-200 flex items-start gap-2.5 text-xs text-[#9A3F2C]">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {success && (
            <div className="mb-4 p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 flex items-start gap-2.5 text-xs text-[#2B6B48]">
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
              <span>Password updated. Redirecting to Executive Dashboard...</span>
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label className="block text-xs font-semibold text-[#171717] mb-1.5">
                Current / Temporary Password
              </label>
              <div className="relative">
                <Input
                  type={showCurrent ? 'text' : 'password'}
                  icon={<Lock className="w-4 h-4" />}
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  required
                  autoComplete="current-password"
                />
                <button
                  type="button"
                  onClick={() => setShowCurrent(!showCurrent)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-[#66625B] hover:text-[#171717] p-1"
                  aria-label="Toggle current password visibility"
                >
                  {showCurrent ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-[#171717] mb-1.5">
                New Password
              </label>
              <div className="relative">
                <Input
                  type={showNew ? 'text' : 'password'}
                  icon={<Lock className="w-4 h-4" />}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  required
                  autoComplete="new-password"
                />
                <button
                  type="button"
                  onClick={() => setShowNew(!showNew)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-[#66625B] hover:text-[#171717] p-1"
                  aria-label="Toggle new password visibility"
                >
                  {showNew ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>

              {newPassword.length > 0 && (
                <div className="mt-2 space-y-1.5">
                  <div className="grid grid-cols-4 gap-1 h-1.5">
                    {[1, 2, 3, 4].map((step) => (
                      <div
                        key={step}
                        className={`h-full rounded-full ${
                          step <= strengthScore
                            ? strengthScore <= 2
                              ? 'bg-[#9A3F2C]'
                              : strengthScore === 3
                              ? 'bg-[#C07D2B]'
                              : 'bg-[#2B6B48]'
                            : 'bg-[#EEE8DC]'
                        }`}
                      />
                    ))}
                  </div>
                  <div className="grid grid-cols-2 gap-1 text-[10px] text-[#66625B]">
                    <span className="flex items-center gap-1">
                      {criteria.length ? <Check className="w-3 h-3 text-[#2B6B48]" /> : <X className="w-3 h-3 text-[#98948D]" />}
                      At least 8 characters
                    </span>
                    <span className="flex items-center gap-1">
                      {criteria.upper ? <Check className="w-3 h-3 text-[#2B6B48]" /> : <X className="w-3 h-3 text-[#98948D]" />}
                      Uppercase letter
                    </span>
                    <span className="flex items-center gap-1">
                      {criteria.lower ? <Check className="w-3 h-3 text-[#2B6B48]" /> : <X className="w-3 h-3 text-[#98948D]" />}
                      Lowercase letter
                    </span>
                    <span className="flex items-center gap-1">
                      {criteria.number ? <Check className="w-3 h-3 text-[#2B6B48]" /> : <X className="w-3 h-3 text-[#98948D]" />}
                      Number (0-9)
                    </span>
                  </div>
                </div>
              )}
            </div>

            <div>
              <label className="block text-xs font-semibold text-[#171717] mb-1.5">
                Confirm New Password
              </label>
              <div className="relative">
                <Input
                  type={showConfirm ? 'text' : 'password'}
                  icon={<Lock className="w-4 h-4" />}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  required
                  autoComplete="new-password"
                  className={!passwordsMatch ? 'border-rose-400' : ''}
                />
                <button
                  type="button"
                  onClick={() => setShowConfirm(!showConfirm)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-[#66625B] hover:text-[#171717] p-1"
                  aria-label="Toggle confirm password visibility"
                >
                  {showConfirm ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
              {!passwordsMatch && (
                <p className="text-[11px] text-[#9A3F2C] mt-1">Passwords do not match.</p>
              )}
            </div>

            <Button
              type="submit"
              variant="primary"
              size="lg"
              className="w-full"
              isLoading={isLoading}
              disabled={success || !passwordsMatch || strengthScore < 4}
            >
              <span>Update Password &amp; Continue</span>
              <ArrowRight className="w-4 h-4" />
            </Button>
          </form>

          <div className="mt-5 pt-4 border-t border-[#DED7CA] flex items-center justify-between text-xs">
            <button
              type="button"
              onClick={handleLogout}
              className="inline-flex items-center gap-1.5 text-[#9A3F2C] hover:underline font-medium cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              Sign Out
            </button>
            {!mustChange && (
              <button
                type="button"
                onClick={() => router.push('/dashboard')}
                className="text-[#7A5D33] hover:underline font-medium cursor-pointer"
              >
                Back to Dashboard
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
