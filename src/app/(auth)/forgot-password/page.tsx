'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { Mail, ArrowLeft, CheckCircle2, AlertCircle, Shield } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submittedMessage, setSubmittedMessage] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setIsLoading(true);

    try {
      const res = await fetch('/api/admin/forgot-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: email.trim() }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Unable to process recovery request.');
      }
      setSubmittedMessage(
        data.message ||
          'If an eligible administrator account exists for that email address, password reset instructions have been sent.'
      );
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'An unexpected error occurred.');
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#F6F2EA] flex flex-col justify-center items-center p-4">
      <div className="w-full max-w-md">
        <div className="text-center mb-8">
          <div className="flex justify-center mb-4">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src="https://sofisam-seven.vercel.app/logo-dark.png"
              alt="SOFISAM"
              className="h-11 sm:h-12 w-auto object-contain"
            />
          </div>
          <p className="text-xs uppercase tracking-widest text-[#7A5D33] font-semibold mt-2">
            Administrator Password Recovery
          </p>
        </div>

        <div className="bg-white rounded-2xl border border-[#DED7CA] p-6 sm:p-8 shadow-[0_10px_35px_rgba(40,30,15,0.06)]">
          <div className="mb-6">
            <h1 className="text-base font-bold text-[#171717]">Reset Your Password</h1>
            <p className="text-xs text-[#66625B] mt-1">
              Enter your registered administrator email address. If eligible, we will send a single-use recovery link valid for 30 minutes.
            </p>
          </div>

          {error && (
            <div className="mb-5 p-3 rounded-xl bg-rose-50 border border-rose-200 flex items-start gap-2.5 text-xs text-[#9A3F2C]">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {submittedMessage ? (
            <div className="space-y-5">
              <div className="p-4 rounded-xl bg-emerald-50 border border-emerald-200 flex items-start gap-2.5 text-xs text-[#2B6B48]">
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{submittedMessage}</span>
              </div>
              <Link
                href="/login"
                className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-[#171717] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#2C2A26] transition-colors"
              >
                <ArrowLeft className="w-4 h-4" />
                Return to Sign In
              </Link>
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="space-y-4">
              <div>
                <label htmlFor="forgot-email" className="block text-xs font-semibold text-[#171717] mb-1.5">
                  Admin Email Address
                </label>
                <Input
                  id="forgot-email"
                  type="email"
                  icon={<Mail className="w-4 h-4" />}
                  placeholder="admin@sofisam.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  required
                  autoComplete="email"
                />
              </div>

              <Button
                type="submit"
                variant="primary"
                size="lg"
                className="w-full"
                isLoading={isLoading}
              >
                Send Recovery Link
              </Button>
            </form>
          )}

          <div className="mt-6 pt-5 border-t border-[#DED7CA] flex items-center justify-between text-[11px] text-[#66625B]">
            <span className="flex items-center gap-1.5">
              <Shield className="w-3.5 h-3.5 text-[#C7A46A]" />
              <span>Single-use encrypted link</span>
            </span>
            <Link href="/login" className="font-medium text-[#7A5D33] hover:text-[#C7A46A] hover:underline">
              Back to Sign In
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}
