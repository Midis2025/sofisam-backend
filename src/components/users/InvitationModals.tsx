'use client';

import React, { useState } from 'react';
import { AlertCircle, Mail, Send } from 'lucide-react';
import { Modal } from '@/components/ui/Modal';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { AdminInvitationItem } from '@/types';

/* ============================================================================
 * INVITE ADMIN MODAL
 * ========================================================================== */
function InviteAdminForm({
  onClose,
  onInvited,
}: {
  onClose: () => void;
  onInvited: (message: string, warning?: string) => void;
}) {
  const [email, setEmail] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setIsSubmitting(true);

    try {
      const res = await fetch('/api/admin/users/invitations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: email.trim() }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Failed to send invitation.');
      }
      onInvited(data.message, data.emailWarning);
      onClose();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to send invitation.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      {error && (
        <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 flex items-start gap-2 text-xs text-[#9A3F2C]">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}

      <div>
        <label htmlFor="invite-admin-email" className="block text-xs font-semibold text-[#171717] mb-1.5">
          Invitee Email Address
        </label>
        <Input
          id="invite-admin-email"
          type="email"
          icon={<Mail className="w-4 h-4" />}
          placeholder="colleague@sofisam.com"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          required
        />
        <p className="text-[11px] text-[#66625B] mt-1.5">
          A single-use activation link (valid for 24 hours) will be sent so the new Administrator can set their own name and password.
        </p>
      </div>

      <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-[#DED7CA]">
        <Button type="button" variant="outline" onClick={onClose} disabled={isSubmitting}>
          Cancel
        </Button>
        <Button type="submit" variant="gold" isLoading={isSubmitting}>
          <Send className="w-3.5 h-3.5" />
          Send Invitation
        </Button>
      </div>
    </form>
  );
}

export function InviteAdminModal({
  isOpen,
  onClose,
  onInvited,
}: {
  isOpen: boolean;
  onClose: () => void;
  onInvited: (message: string, warning?: string) => void;
}) {
  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title="Invite Administrator"
      description="Send a secure single-use onboarding link without sharing temporary passwords."
    >
      {isOpen && <InviteAdminForm onClose={onClose} onInvited={onInvited} />}
    </Modal>
  );
}

/* ============================================================================
 * RESEND INVITATION CONFIRMATION MODAL
 * ========================================================================== */
function ResendInvitationInner({
  invitation,
  onClose,
  onResent,
}: {
  invitation: AdminInvitationItem;
  onClose: () => void;
  onResent: (message: string, warning?: string) => void;
}) {
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleConfirm = async () => {
    setIsSubmitting(true);
    setError(null);
    try {
      const res = await fetch(`/api/admin/users/invitations/${invitation._id}/resend`, {
        method: 'POST',
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Failed to resend invitation.');
      }
      onResent(data.message, data.emailWarning);
      onClose();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to resend invitation.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="space-y-4">
      {error && (
        <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-xs text-[#9A3F2C]">
          {error}
        </div>
      )}
      <p className="text-xs text-[#66625B]">
        Resending the invitation to{' '}
        <span className="font-semibold text-[#171717]">{invitation.email}</span> will generate a new
        24-hour activation link and invalidate the previous link.
      </p>
      <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-[#DED7CA]">
        <Button type="button" variant="outline" onClick={onClose} disabled={isSubmitting}>
          Cancel
        </Button>
        <Button type="button" variant="primary" onClick={handleConfirm} isLoading={isSubmitting}>
          Resend Invitation
        </Button>
      </div>
    </div>
  );
}

export function ResendInvitationModal({
  invitation,
  onClose,
  onResent,
}: {
  invitation: AdminInvitationItem | null;
  onClose: () => void;
  onResent: (message: string, warning?: string) => void;
}) {
  return (
    <Modal
      isOpen={Boolean(invitation)}
      onClose={onClose}
      title="Resend Administrator Invitation"
      description="Issue a fresh activation token and invalidate the prior link."
    >
      {invitation && (
        <ResendInvitationInner
          key={`${invitation._id}-${invitation.resendCount}`}
          invitation={invitation}
          onClose={onClose}
          onResent={onResent}
        />
      )}
    </Modal>
  );
}

/* ============================================================================
 * REVOKE INVITATION CONFIRMATION MODAL
 * ========================================================================== */
function RevokeInvitationInner({
  invitation,
  onClose,
  onRevoked,
}: {
  invitation: AdminInvitationItem;
  onClose: () => void;
  onRevoked: (message: string) => void;
}) {
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleConfirm = async () => {
    setIsSubmitting(true);
    setError(null);
    try {
      const res = await fetch(`/api/admin/users/invitations/${invitation._id}/revoke`, {
        method: 'POST',
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Failed to revoke invitation.');
      }
      onRevoked(data.message);
      onClose();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to revoke invitation.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="space-y-4">
      {error && (
        <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-xs text-[#9A3F2C]">
          {error}
        </div>
      )}
      <p className="text-xs text-[#66625B]">
        Revoking the invitation for{' '}
        <span className="font-semibold text-[#171717]">{invitation.email}</span> immediately blocks
        activation using that link.
      </p>
      <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-[#DED7CA]">
        <Button type="button" variant="outline" onClick={onClose} disabled={isSubmitting}>
          Cancel
        </Button>
        <Button type="button" variant="danger" onClick={handleConfirm} isLoading={isSubmitting}>
          Revoke Invitation
        </Button>
      </div>
    </div>
  );
}

export function RevokeInvitationModal({
  invitation,
  onClose,
  onRevoked,
}: {
  invitation: AdminInvitationItem | null;
  onClose: () => void;
  onRevoked: (message: string) => void;
}) {
  return (
    <Modal
      isOpen={Boolean(invitation)}
      onClose={onClose}
      title="Revoke Administrator Invitation"
      description="Permanently invalidate this pending invitation token."
    >
      {invitation && (
        <RevokeInvitationInner
          key={invitation._id}
          invitation={invitation}
          onClose={onClose}
          onRevoked={onRevoked}
        />
      )}
    </Modal>
  );
}
