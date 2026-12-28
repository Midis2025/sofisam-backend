'use client';

import React, { useMemo, useState, useEffect } from 'react';
import {
  Eye,
  EyeOff,
  AlertCircle,
  Lock,
  Mail,
  User as UserIcon,
  Shield,
  Clock,
  Activity,
} from 'lucide-react';
import { Modal } from '@/components/ui/Modal';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Badge } from '@/components/ui/Badge';
import {
  getPasswordCriteria,
  PasswordStrengthMeter,
} from '@/components/users/PasswordStrengthMeter';
import { AdminActivityLogItem, AdminUser } from '@/types';
import { formatDate } from '@/lib/utils';

/* ============================================================================
 * CREATE ADMIN MODAL
 * ========================================================================== */
interface CreateAdminModalProps {
  isOpen: boolean;
  onClose: () => void;
  onCreated: (user: AdminUser) => void;
}

function CreateAdminForm({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: (user: AdminUser) => void;
}) {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [initialPassword, setInitialPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const { score } = useMemo(() => getPasswordCriteria(initialPassword), [initialPassword]);
  const passwordsMatch = !confirmPassword || initialPassword === confirmPassword;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (name.trim().length < 2) {
      setError('Full name must be at least 2 characters.');
      return;
    }
    if (initialPassword !== confirmPassword) {
      setError('Initial passwords do not match.');
      return;
    }
    if (score < 4) {
      setError('Initial password must meet all 4 complexity requirements.');
      return;
    }

    setIsSubmitting(true);
    try {
      const res = await fetch('/api/admin/users', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: name.trim(),
          email: email.trim(),
          initialPassword,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Failed to create administrator account.');
      }
      onCreated(data.data);
      onClose();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to create administrator.');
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
        <label htmlFor="create-admin-name" className="block text-xs font-semibold text-[#171717] mb-1.5">
          Full Name
        </label>
        <Input
          id="create-admin-name"
          type="text"
          icon={<UserIcon className="w-4 h-4" />}
          placeholder="e.g. Elena Vance"
          value={name}
          onChange={(e) => setName(e.target.value)}
          required
        />
      </div>

      <div>
        <label htmlFor="create-admin-email" className="block text-xs font-semibold text-[#171717] mb-1.5">
          Corporate Email Address
        </label>
        <Input
          id="create-admin-email"
          type="email"
          icon={<Mail className="w-4 h-4" />}
          placeholder="name@sofisam.com"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          required
        />
      </div>

      <div>
        <label htmlFor="create-admin-password" className="block text-xs font-semibold text-[#171717] mb-1.5">
          Initial Password
        </label>
        <div className="relative">
          <Input
            id="create-admin-password"
            type={showPassword ? 'text' : 'password'}
            icon={<Lock className="w-4 h-4" />}
            placeholder="Minimum 8 characters with uppercase, lowercase & number"
            value={initialPassword}
            onChange={(e) => setInitialPassword(e.target.value)}
            required
            autoComplete="new-password"
          />
          <button
            type="button"
            onClick={() => setShowPassword(!showPassword)}
            className="absolute right-3 top-1/2 -translate-y-1/2 text-[#66625B] hover:text-[#171717] p-1"
            aria-label="Toggle initial password visibility"
          >
            {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
          </button>
        </div>
        <PasswordStrengthMeter password={initialPassword} />
      </div>

      <div>
        <label htmlFor="create-admin-confirm" className="block text-xs font-semibold text-[#171717] mb-1.5">
          Confirm Initial Password
        </label>
        <div className="relative">
          <Input
            id="create-admin-confirm"
            type={showConfirm ? 'text' : 'password'}
            icon={<Lock className="w-4 h-4" />}
            placeholder="Re-enter initial password"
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

      <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-[#DED7CA]">
        <Button type="button" variant="outline" onClick={onClose} disabled={isSubmitting}>
          Cancel
        </Button>
        <Button
          type="submit"
          variant="primary"
          isLoading={isSubmitting}
          disabled={!passwordsMatch || score < 4}
        >
          Create Admin
        </Button>
      </div>
    </form>
  );
}

export function CreateAdminModal({ isOpen, onClose, onCreated }: CreateAdminModalProps) {
  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title="Create Administrator Account"
      description="Provision a new CRM Administrator. They will be required to change this initial password upon first sign-in."
    >
      {isOpen && <CreateAdminForm onClose={onClose} onCreated={onCreated} />}
    </Modal>
  );
}

/* ============================================================================
 * EDIT ADMIN MODAL
 * ========================================================================== */
interface EditAdminModalProps {
  user: AdminUser | null;
  onClose: () => void;
  onUpdated: (user: AdminUser) => void;
}

function EditAdminForm({
  user,
  onClose,
  onUpdated,
}: {
  user: AdminUser;
  onClose: () => void;
  onUpdated: (user: AdminUser) => void;
}) {
  const [name, setName] = useState(user.name);
  const [email, setEmail] = useState(user.email);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (name.trim().length < 2) {
      setError('Full name must be at least 2 characters.');
      return;
    }

    setIsSubmitting(true);
    try {
      const res = await fetch(`/api/admin/users/${user._id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: name.trim(),
          email: email.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Failed to update administrator details.');
      }
      onUpdated(data.data);
      onClose();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to update administrator.');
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
        <label htmlFor="edit-admin-name" className="block text-xs font-semibold text-[#171717] mb-1.5">
          Full Name
        </label>
        <Input
          id="edit-admin-name"
          type="text"
          icon={<UserIcon className="w-4 h-4" />}
          value={name}
          onChange={(e) => setName(e.target.value)}
          required
        />
      </div>

      <div>
        <label htmlFor="edit-admin-email" className="block text-xs font-semibold text-[#171717] mb-1.5">
          Corporate Email Address
        </label>
        <Input
          id="edit-admin-email"
          type="email"
          icon={<Mail className="w-4 h-4" />}
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          required
        />
      </div>

      <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-[#DED7CA]">
        <Button type="button" variant="outline" onClick={onClose} disabled={isSubmitting}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" isLoading={isSubmitting}>
          Save Changes
        </Button>
      </div>
    </form>
  );
}

export function EditAdminModal({ user, onClose, onUpdated }: EditAdminModalProps) {
  return (
    <Modal
      isOpen={Boolean(user)}
      onClose={onClose}
      title="Edit Administrator Details"
      description="Update approved profile fields. Changing the email address invalidates the user's active sessions."
    >
      {user && <EditAdminForm key={user._id} user={user} onClose={onClose} onUpdated={onUpdated} />}
    </Modal>
  );
}

/* ============================================================================
 * VIEW ADMIN DETAILS MODAL
 * ========================================================================== */
interface ViewAdminModalProps {
  userId: string | null;
  onClose: () => void;
}

function ViewAdminContent({ userId, onClose }: { userId: string; onClose: () => void }) {
  const [state, setState] = useState<{
    loaded: boolean;
    user: AdminUser | null;
    activity: AdminActivityLogItem[];
    error: string | null;
  }>({
    loaded: false,
    user: null,
    activity: [],
    error: null,
  });

  useEffect(() => {
    let mounted = true;
    const controller = new AbortController();

    fetch(`/api/admin/users/${userId}`, {
      cache: 'no-store',
      signal: controller.signal,
    })
      .then(async (res) => {
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Failed to load details.');
        if (mounted) {
          setState({
            loaded: true,
            user: data.data,
            activity: data.activity || [],
            error: null,
          });
        }
      })
      .catch((err: unknown) => {
        if (mounted && (err as Error)?.name !== 'AbortError') {
          setState({
            loaded: true,
            user: null,
            activity: [],
            error: err instanceof Error ? err.message : 'Unable to load administrator.',
          });
        }
      });

    return () => {
      mounted = false;
      controller.abort();
    };
  }, [userId]);

  if (!state.loaded) {
    return (
      <div className="py-10 text-center text-xs text-[#66625B]">
        Loading administrator details...
      </div>
    );
  }

  if (state.error) {
    return (
      <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-xs text-[#9A3F2C]">
        {state.error}
      </div>
    );
  }

  if (!state.user) return null;

  const { user, activity } = state;

  return (
    <div className="space-y-5">
      <div className="flex items-start justify-between gap-3 pb-4 border-b border-[#DED7CA]">
        <div>
          <h4 className="text-sm font-bold text-[#171717]">{user.name}</h4>
          <p className="text-xs text-[#66625B] mt-0.5">{user.email}</p>
        </div>
        <div className="flex items-center gap-1.5">
          <Badge variant="gold">
            <Shield className="w-3 h-3 mr-1" />
            {user.role === 'super_admin' ? 'Super Admin' : 'Admin'}
          </Badge>
          <Badge variant={user.isActive ? 'success' : 'default'}>
            {user.isActive ? 'Active' : 'Inactive'}
          </Badge>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 text-xs">
        <div className="p-2.5 rounded-lg bg-[#FBF9F5] border border-[#DED7CA]">
          <span className="text-[#66625B] block">Created</span>
          <span className="font-medium text-[#171717] mt-0.5 block">
            {formatDate(user.createdAt)}
          </span>
        </div>
        <div className="p-2.5 rounded-lg bg-[#FBF9F5] border border-[#DED7CA]">
          <span className="text-[#66625B] block">Last Login</span>
          <span className="font-medium text-[#171717] mt-0.5 block">
            {user.lastLoginAt ? formatDate(user.lastLoginAt) : 'Never'}
          </span>
        </div>
        <div className="p-2.5 rounded-lg bg-[#FBF9F5] border border-[#DED7CA]">
          <span className="text-[#66625B] block">Password Changed</span>
          <span className="font-medium text-[#171717] mt-0.5 block">
            {user.passwordChangedAt ? formatDate(user.passwordChangedAt) : 'Initial'}
          </span>
        </div>
        <div className="p-2.5 rounded-lg bg-[#FBF9F5] border border-[#DED7CA]">
          <span className="text-[#66625B] block">Password Rotation</span>
          <span className="font-medium text-[#171717] mt-0.5 block">
            {user.mustChangePassword ? 'Required on next login' : 'Up to date'}
          </span>
        </div>
      </div>

      <div>
        <h5 className="text-xs font-semibold text-[#171717] flex items-center gap-1.5 mb-2">
          <Activity className="w-3.5 h-3.5 text-[#C7A46A]" />
          Recent Account Activity
        </h5>
        {activity.length === 0 ? (
          <p className="text-xs text-[#66625B]">No recorded activity yet.</p>
        ) : (
          <div className="max-h-44 overflow-y-auto space-y-2 pr-1">
            {activity.map((item) => (
              <div
                key={item._id}
                className="p-2.5 rounded-lg bg-[#FBF9F5] border border-[#DED7CA] flex items-center justify-between text-[11px]"
              >
                <div>
                  <span className="font-semibold text-[#171717]">
                    {item.action.replace(/_/g, ' ')}
                  </span>
                  {item.actorName && (
                    <span className="text-[#66625B] ml-1.5">by {item.actorName}</span>
                  )}
                </div>
                <span className="text-[#66625B] flex items-center gap-1 shrink-0">
                  <Clock className="w-3 h-3" />
                  {formatDate(item.createdAt)}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="flex justify-end pt-3 border-t border-[#DED7CA]">
        <Button variant="outline" onClick={onClose}>
          Close
        </Button>
      </div>
    </div>
  );
}

export function ViewAdminModal({ userId, onClose }: ViewAdminModalProps) {
  return (
    <Modal
      isOpen={Boolean(userId)}
      onClose={onClose}
      title="Administrator Profile"
      description="Account metadata and security audit history"
    >
      {userId && <ViewAdminContent key={userId} userId={userId} onClose={onClose} />}
    </Modal>
  );
}

/* ============================================================================
 * ACTIVATE / DEACTIVATE CONFIRMATION MODAL
 * ========================================================================== */
interface StatusConfirmModalProps {
  user: AdminUser | null;
  onClose: () => void;
  onConfirmed: (user: AdminUser, message: string) => void;
}

function StatusConfirmInner({
  user,
  onClose,
  onConfirmed,
}: {
  user: AdminUser;
  onClose: () => void;
  onConfirmed: (user: AdminUser, message: string) => void;
}) {
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const targetActive = !user.isActive;

  const handleConfirm = async () => {
    setIsSubmitting(true);
    setError(null);

    try {
      const res = await fetch(`/api/admin/users/${user._id}/status`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ isActive: targetActive }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Failed to update administrator status.');
      }
      onConfirmed(data.data, data.message);
      onClose();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Status update failed.');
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
        Confirm {targetActive ? 'reactivation' : 'deactivation'} for{' '}
        <span className="font-semibold text-[#171717]">{user.name}</span> ({user.email}).
      </p>
      <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-[#DED7CA]">
        <Button type="button" variant="outline" onClick={onClose} disabled={isSubmitting}>
          Cancel
        </Button>
        <Button
          type="button"
          variant={targetActive ? 'primary' : 'danger'}
          onClick={handleConfirm}
          isLoading={isSubmitting}
        >
          {targetActive ? 'Reactivate Account' : 'Deactivate Account'}
        </Button>
      </div>
    </div>
  );
}

export function StatusConfirmModal({ user, onClose, onConfirmed }: StatusConfirmModalProps) {
  const targetActive = user ? !user.isActive : false;

  return (
    <Modal
      isOpen={Boolean(user)}
      onClose={onClose}
      title={targetActive ? 'Reactivate Administrator' : 'Deactivate Administrator'}
      description={
        targetActive
          ? 'Restores account login capability. All previous JWT sessions remain invalid and a fresh login is required.'
          : 'Immediately terminates all active sessions and prevents sign-in while preserving audit history.'
      }
    >
      {user && (
        <StatusConfirmInner
          key={`${user._id}-${user.isActive}`}
          user={user}
          onClose={onClose}
          onConfirmed={onConfirmed}
        />
      )}
    </Modal>
  );
}

/* ============================================================================
 * RESET PASSWORD MODAL
 * ========================================================================== */
interface ResetPasswordModalProps {
  user: AdminUser | null;
  onClose: () => void;
  onResetComplete: (message: string) => void;
}

function ResetPasswordForm({
  user,
  onClose,
  onResetComplete,
}: {
  user: AdminUser;
  onClose: () => void;
  onResetComplete: (message: string) => void;
}) {
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [requirePasswordChange, setRequirePasswordChange] = useState(true);
  const [showPassword, setShowPassword] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const { score } = useMemo(() => getPasswordCriteria(newPassword), [newPassword]);
  const passwordsMatch = !confirmPassword || newPassword === confirmPassword;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (newPassword !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }
    if (score < 4) {
      setError('Password must meet all 4 complexity requirements.');
      return;
    }

    setIsSubmitting(true);
    try {
      const res = await fetch(`/api/admin/users/${user._id}/reset-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ newPassword, requirePasswordChange }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Failed to reset password.');
      }
      onResetComplete(data.message);
      onClose();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to reset password.');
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
        <label htmlFor="reset-admin-pw" className="block text-xs font-semibold text-[#171717] mb-1.5">
          New Password
        </label>
        <div className="relative">
          <Input
            id="reset-admin-pw"
            type={showPassword ? 'text' : 'password'}
            icon={<Lock className="w-4 h-4" />}
            placeholder="Minimum 8 characters with uppercase, lowercase & number"
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            required
            autoComplete="new-password"
          />
          <button
            type="button"
            onClick={() => setShowPassword(!showPassword)}
            className="absolute right-3 top-1/2 -translate-y-1/2 text-[#66625B] hover:text-[#171717] p-1"
            aria-label="Toggle reset password visibility"
          >
            {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
          </button>
        </div>
        <PasswordStrengthMeter password={newPassword} />
      </div>

      <div>
        <label htmlFor="reset-admin-confirm" className="block text-xs font-semibold text-[#171717] mb-1.5">
          Confirm New Password
        </label>
        <Input
          id="reset-admin-confirm"
          type={showPassword ? 'text' : 'password'}
          icon={<Lock className="w-4 h-4" />}
          placeholder="Re-enter new password"
          value={confirmPassword}
          onChange={(e) => setConfirmPassword(e.target.value)}
          required
          autoComplete="new-password"
          className={!passwordsMatch ? 'border-rose-400' : ''}
        />
        {!passwordsMatch && (
          <p className="text-[11px] text-[#9A3F2C] mt-1">Passwords do not match.</p>
        )}
      </div>

      <label className="flex items-center gap-2 text-xs text-[#171717] cursor-pointer select-none">
        <input
          type="checkbox"
          checked={requirePasswordChange}
          onChange={(e) => setRequirePasswordChange(e.target.checked)}
          className="rounded border-[#DED7CA] accent-[#171717]"
        />
        <span>Require administrator to change password on next sign-in</span>
      </label>

      <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-[#DED7CA]">
        <Button type="button" variant="outline" onClick={onClose} disabled={isSubmitting}>
          Cancel
        </Button>
        <Button
          type="submit"
          variant="danger"
          isLoading={isSubmitting}
          disabled={!passwordsMatch || score < 4}
        >
          Reset Password
        </Button>
      </div>
    </form>
  );
}

export function ResetPasswordModal({
  user,
  onClose,
  onResetComplete,
}: ResetPasswordModalProps) {
  return (
    <Modal
      isOpen={Boolean(user)}
      onClose={onClose}
      title="Reset Administrator Password"
      description={
        user
          ? `Set a new password for ${user.name}. All active sessions for this user will be immediately invalidated.`
          : ''
      }
    >
      {user && (
        <ResetPasswordForm
          key={user._id}
          user={user}
          onClose={onClose}
          onResetComplete={onResetComplete}
        />
      )}
    </Modal>
  );
}
