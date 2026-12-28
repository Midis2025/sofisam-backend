'use client';

import React, { useMemo } from 'react';
import { Check, X } from 'lucide-react';

export function getPasswordCriteria(password: string) {
  const criteria = {
    length: password.length >= 8,
    upper: /[A-Z]/.test(password),
    lower: /[a-z]/.test(password),
    number: /[0-9]/.test(password),
  };
  const score =
    (criteria.length ? 1 : 0) +
    (criteria.upper ? 1 : 0) +
    (criteria.lower ? 1 : 0) +
    (criteria.number ? 1 : 0);
  return { criteria, score };
}

export function PasswordStrengthMeter({ password }: { password: string }) {
  const { criteria, score } = useMemo(() => getPasswordCriteria(password), [password]);
  if (!password) return null;

  const label = score <= 2 ? 'Weak' : score === 3 ? 'Moderate' : 'Strong';
  const labelColor =
    score <= 2 ? 'text-[#9A3F2C]' : score === 3 ? 'text-[#C07D2B]' : 'text-[#2B6B48]';

  return (
    <div className="mt-2 space-y-1.5">
      <div className="flex items-center justify-between text-[10px]">
        <span className="text-[#66625B]">Password strength</span>
        <span className={`font-bold ${labelColor}`}>{label}</span>
      </div>
      <div className="grid grid-cols-4 gap-1 h-1.5">
        {[1, 2, 3, 4].map((step) => (
          <div
            key={step}
            className={`h-full rounded-full transition-colors ${
              step <= score
                ? score <= 2
                  ? 'bg-[#9A3F2C]'
                  : score === 3
                  ? 'bg-[#C07D2B]'
                  : 'bg-[#2B6B48]'
                : 'bg-[#EEE8DC]'
            }`}
          />
        ))}
      </div>
      <div className="grid grid-cols-2 gap-1 text-[10px] text-[#66625B]">
        <span className="flex items-center gap-1">
          {criteria.length ? (
            <Check className="w-3 h-3 text-[#2B6B48]" />
          ) : (
            <X className="w-3 h-3 text-[#98948D]" />
          )}
          Min 8 characters
        </span>
        <span className="flex items-center gap-1">
          {criteria.upper ? (
            <Check className="w-3 h-3 text-[#2B6B48]" />
          ) : (
            <X className="w-3 h-3 text-[#98948D]" />
          )}
          Uppercase letter
        </span>
        <span className="flex items-center gap-1">
          {criteria.lower ? (
            <Check className="w-3 h-3 text-[#2B6B48]" />
          ) : (
            <X className="w-3 h-3 text-[#98948D]" />
          )}
          Lowercase letter
        </span>
        <span className="flex items-center gap-1">
          {criteria.number ? (
            <Check className="w-3 h-3 text-[#2B6B48]" />
          ) : (
            <X className="w-3 h-3 text-[#98948D]" />
          )}
          Number (0-9)
        </span>
      </div>
    </div>
  );
}
