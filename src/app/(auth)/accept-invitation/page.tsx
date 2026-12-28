'use client';

import React, { Suspense, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  User,
  Mail,
  Lock,
  Eye,
  EyeOff,
  AlertCircle,
  CheckCircle2,
  ShieldCheck,
  ArrowRight,
} from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import {
  getPasswordCriteria,
  PasswordStrengthMeter,
} from '@/components/users/PasswordStrengthMeter';

function AcceptInvitationForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const token = searchParams.get('token') || '';

  const [validationState, setValidationState] = useState<{
    checked: boolean;
    valid: boolean;
    email: string;
    error: string | null;
  }>({
    checked: false,
    valid: false,
    email: '',
    error: null,
  });

  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);

  useEffect(() => {
    let mounted = true;
    const controller = new AbortController();

    async function validateInvitation() {
      if (!token) {
        if (mounted) {
          setValidationState({
            checked: true,
            valid: false,
            email: '',
            error: 'No invitation token was provided in this link.',
          });
        }
        return;
      }

      try {
        const res = await fetch(
          `/api/admin/accept-invitation?token=${encodeURIComponent(token)}`,
          { cache: 'no-store', signal: controller.signal }
        );
        const data = await res.json();
        if (!mounted) return;

        if (!res.ok || !data.valid) {
          setValidationState({
            checked: true,
            valid: false,
            email: '',
            error: data.error || 'This invitation link is invalid, revoked, or has expired.',
          });
        } else {
          setValidationState({
            checked: true,
            valid: true,
            email: data.email || '',
            error: null,
          });
        }
      } catch (err: unknown) {
        if (mounted && (err as Error)?.name !== 'AbortError') {
          setValidationState({
            checked: true,
            valid: false,
            email: '',
            error: 'Unable to verify invitation link.',
          });
        }
      }
    }

    validateInvitation();
    return () => {
      mounted = false;
      controller.abort();
    };
  }, [token]);

  const { score } = useMemo(() => getPasswordCriteria(password), [password]);
  const passwordsMatch = !confirmPassword || password === confirmPassword;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitError(null);

    if (name.trim().length < 2) {
      setSubmitError('Full name must be at least 2 characters.');
      return;
    }
    if (password !== confirmPassword) {
      setSubmitError('Passwords do not match.');
      return;
    }
    if (score < 4) {
      setSubmitError('Password must meet all 4 institutional complexity requirements.');
      return;
    }

    setIsSubmitting(true);
    try {
      const res = await fetch('/api/admin/accept-invitation', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token,
          name: name.trim(),
          password,
          confirmPassword,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Failed to activate administrator account.');
      }
      setSuccess(true);
      setTimeout(() => {
        router.push('/login');
      }, 2000);
    } catch (err: unknown) {
      setSubmitError(err instanceof Error ? err.message : 'Unable to activate account.');
    } finally {
      setIsSubmitting(false);
    }
  };

  if (!validationState.checked) {
    return (
      <div className="bg-white rounded-2xl border border-[#DED7CA] p-8 text-center text-xs text-[#66625B]">
        Validating invitation link...
      </div>
    );
  }

  if (!validationState.valid) {
    return (
      <div className="bg-white rounded-2xl border border-[#DED7CA] p-8 text-center space-y-4">
        <div className="w-12 h-12 rounded-full bg-rose-50 text-[#9A3F2C] border border-rose-200 flex items-center justify-center mx-auto">
          <AlertCircle className="w-6 h-6" />
        </div>
        <h2 className="text-base font-bold text-[#171717]">Invitation Unavailable</h2>
        <p className="text-xs text-[#66625B]">{validationState.error}</p>
        <div className="pt-2">
          <Link
            href="/login"
            className="inline-flex items-center justify-center rounded-lg bg-[#171717] px-4 py-2 text-xs font-semibold text-white hover:bg-[#2C2A26]"
          >
            Return to Sign In
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="bg-white rounded-2xl border border-[#DED7CA] p-6 sm:p-8 shadow-[0_10px_35px_rgba(40,30,15,0.06)]">
      <div className="mb-5 pb-4 border-b border-[#DED7CA]">
        <h1 className="text-base font-bold text-[#171717]">Activate Administrator Account</h1>
        <p className="text-xs text-[#66625B] mt-1">
          Complete your profile and choose your personal password to activate your SOFISAM CRM access.
        </p>
      </div>

      {submitError && (
        <div className="mb-4 p-3 rounded-xl bg-rose-50 border border-rose-200 flex items-start gap-2.5 text-xs text-[#9A3F2C]">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{submitError}</span>
        </div>
      )}

      {success ? (
        <div className="space-y-4">
          <div className="p-4 rounded-xl bg-emerald-50 border border-emerald-200 flex items-start gap-2.5 text-xs text-[#2B6B48]">
            <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
            <span>
              Account activated successfully. Redirecting to Sign In...
            </span>
          </div>
          <Link
            href="/login"
            className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-[#171717] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#2C2A26]"
          >
            Proceed to Sign In
          </Link>
        </div>
      ) : (
        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label htmlFor="invite-email-readonly" className="block text-xs font-semibold text-[#171717] mb-1.5">
              Invited Corporate Email
            </label>
            <Input
              id="invite-email-readonly"
              type="email"
              icon={<Mail className="w-4 h-4" />}
              value={validationState.email}
              readOnly
              className="bg-[#F6F2EA] cursor-not-allowed"
            />
          </div>

          <div>
            <label htmlFor="invite-full-name" className="block text-xs font-semibold text-[#171717] mb-1.5">
              Full Name
            </label>
            <Input
              id="invite-full-name"
              type="text"
              icon={<User className="w-4 h-4" />}
              placeholder="e.g. Elena Vance"
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
              autoComplete="name"
            />
          </div>

          <div>
            <label htmlFor="invite-password" className="block text-xs font-semibold text-[#171717] mb-1.5">
              Password
            </label>
            <div className="relative">
              <Input
                id="invite-password"
                type={showPassword ? 'text' : 'password'}
                icon={<Lock className="w-4 h-4" />}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                autoComplete="new-password"
              />
              <button
                type="button"
                onClick={() => setShowPassword(!showPassword)}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-[#66625B] hover:text-[#171717] p-1"
                aria-label="Toggle password visibility"
              >
                {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
            <PasswordStrengthMeter password={password} />
          </div>

          <div>
            <label htmlFor="invite-confirm" className="block text-xs font-semibold text-[#171717] mb-1.5">
              Confirm Password
            </label>
            <div className="relative">
              <Input
                id="invite-confirm"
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
            isLoading={isSubmitting}
            disabled={!passwordsMatch || score < 4}
          >
            <span>Activate Account</span>
            <ArrowRight className="w-4 h-4" />
          </Button>
        </form>
      )}
    </div>
  );
}

export default function AcceptInvitationPage() {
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
            Administrator Onboarding
          </div>
        </div>

        <Suspense
          fallback={
            <div className="bg-white rounded-2xl border border-[#DED7CA] p-8 text-center text-xs text-[#66625B]">
              Loading activation portal...
            </div>
          }
        >
          <AcceptInvitationForm />
        </Suspense>
      </div>
    </div>
  );
}
