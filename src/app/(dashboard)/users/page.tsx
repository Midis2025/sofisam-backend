'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Users,
  UserCheck,
  UserX,
  UserPlus,
  Search,
  RefreshCw,
  CheckCircle2,
  AlertCircle,
  Activity,
  Clock,
  Send,
  Mail,
  RotateCw,
  Ban,
} from 'lucide-react';
import { DashboardLayout } from '@/components/layout/DashboardLayout';
import { StatCard } from '@/components/dashboard/StatCard';
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Select } from '@/components/ui/Select';
import { Badge } from '@/components/ui/Badge';
import { UsersTable } from '@/components/users/UsersTable';
import {
  CreateAdminModal,
  EditAdminModal,
  ViewAdminModal,
  StatusConfirmModal,
  ResetPasswordModal,
} from '@/components/users/UserModals';
import {
  InviteAdminModal,
  ResendInvitationModal,
  RevokeInvitationModal,
} from '@/components/users/InvitationModals';
import {
  AdminActivityLogItem,
  AdminInvitationItem,
  AdminUser,
  UsersOverviewMetrics,
} from '@/types';
import { formatDate } from '@/lib/utils';

function UsersManagementContent() {
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [metrics, setMetrics] = useState<UsersOverviewMetrics>({
    totalAdmins: 0,
    activeAdmins: 0,
    inactiveAdmins: 0,
    recentAdmins: 0,
  });
  const [recentActivity, setRecentActivity] = useState<AdminActivityLogItem[]>([]);
  const [invitations, setInvitations] = useState<AdminInvitationItem[]>([]);
  const [pendingInviteCount, setPendingInviteCount] = useState(0);

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'inactive'>('all');
  const [sortBy, setSortBy] = useState<
    'created_desc' | 'created_asc' | 'last_login_desc' | 'last_login_asc'
  >('created_desc');
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [totalItems, setTotalItems] = useState(0);
  const pageSize = 10;

  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);
  const [warningBanner, setWarningBanner] = useState<string | null>(null);

  // Modal states
  const [createOpen, setCreateOpen] = useState(false);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [resendTarget, setResendTarget] = useState<AdminInvitationItem | null>(null);
  const [revokeTarget, setRevokeTarget] = useState<AdminInvitationItem | null>(null);
  const [viewUserId, setViewUserId] = useState<string | null>(null);
  const [editUser, setEditUser] = useState<AdminUser | null>(null);
  const [statusUser, setStatusUser] = useState<AdminUser | null>(null);
  const [resetPasswordUser, setResetPasswordUser] = useState<AdminUser | null>(null);

  const abortRef = useRef<AbortController | null>(null);

  const fetchUsers = useCallback(
    async (manualRefresh = false) => {
      if (abortRef.current) {
        abortRef.current.abort();
      }
      const controller = new AbortController();
      abortRef.current = controller;

      if (manualRefresh) setIsRefreshing(true);
      setError(null);

      try {
        const params = new URLSearchParams();
        if (search.trim()) params.set('search', search.trim());
        if (statusFilter !== 'all') params.set('status', statusFilter);
        params.set('sortBy', sortBy);
        params.set('page', String(page));
        params.set('limit', String(pageSize));

        const [res, invRes] = await Promise.all([
          fetch(`/api/admin/users?${params.toString()}`, {
            cache: 'no-store',
            signal: controller.signal,
          }),
          fetch('/api/admin/users/invitations?limit=20', {
            cache: 'no-store',
            signal: controller.signal,
          }),
        ]);
        const data = await res.json();
        if (!res.ok || !data.success) {
          throw new Error(data.error || 'Failed to load administrator accounts.');
        }
        setUsers(data.data || []);
        setMetrics(
          data.metrics || {
            totalAdmins: 0,
            activeAdmins: 0,
            inactiveAdmins: 0,
            recentAdmins: 0,
          }
        );
        setRecentActivity(data.recentActivity || []);
        setTotalItems(data.pagination?.total || 0);
        setTotalPages(data.pagination?.totalPages || 1);

        if (invRes.ok) {
          const invData = await invRes.json();
          if (invData.success) {
            setInvitations(invData.data || []);
            setPendingInviteCount(invData.metrics?.pendingCount || 0);
          }
        }
      } catch (err: unknown) {
        if ((err as Error)?.name !== 'AbortError') {
          setError(err instanceof Error ? err.message : 'Unable to fetch administrator accounts.');
        }
      } finally {
        setIsLoading(false);
        setIsRefreshing(false);
      }
    },
    [search, statusFilter, sortBy, page, pageSize]
  );

  useEffect(() => {
    let ignore = false;
    const controller = new AbortController();

    async function loadUsers() {
      try {
        const params = new URLSearchParams();
        if (search.trim()) params.set('search', search.trim());
        if (statusFilter !== 'all') params.set('status', statusFilter);
        params.set('sortBy', sortBy);
        params.set('page', String(page));
        params.set('limit', String(pageSize));

        const [res, invRes] = await Promise.all([
          fetch(`/api/admin/users?${params.toString()}`, {
            cache: 'no-store',
            signal: controller.signal,
          }),
          fetch('/api/admin/users/invitations?limit=20', {
            cache: 'no-store',
            signal: controller.signal,
          }),
        ]);
        const data = await res.json();
        if (ignore) return;

        if (!res.ok || !data.success) {
          throw new Error(data.error || 'Failed to load administrator accounts.');
        }
        setError(null);
        setUsers(data.data || []);
        setMetrics(
          data.metrics || {
            totalAdmins: 0,
            activeAdmins: 0,
            inactiveAdmins: 0,
            recentAdmins: 0,
          }
        );
        setRecentActivity(data.recentActivity || []);
        setTotalItems(data.pagination?.total || 0);
        setTotalPages(data.pagination?.totalPages || 1);

        if (invRes.ok && !ignore) {
          const invData = await invRes.json();
          if (invData.success) {
            setInvitations(invData.data || []);
            setPendingInviteCount(invData.metrics?.pendingCount || 0);
          }
        }
      } catch (err: unknown) {
        if (!ignore && (err as Error)?.name !== 'AbortError') {
          setError(err instanceof Error ? err.message : 'Unable to fetch administrator accounts.');
        }
      } finally {
        if (!ignore) {
          setIsLoading(false);
          setIsRefreshing(false);
        }
      }
    }

    loadUsers();
    return () => {
      ignore = true;
      controller.abort();
    };
  }, [search, statusFilter, sortBy, page, pageSize]);

  const showSuccess = (message: string, warning?: string) => {
    setBanner(message);
    setWarningBanner(warning || null);
    setTimeout(() => setBanner(null), 6000);
  };

  return (
    <div className="space-y-6">
      {/* Feedback Banners */}
      {banner && (
        <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 flex items-center justify-between text-xs text-[#2B6B48]">
          <span className="flex items-center gap-2 font-medium">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            {banner}
          </span>
          <button
            type="button"
            onClick={() => setBanner(null)}
            className="text-[#2B6B48] hover:underline font-semibold"
          >
            Dismiss
          </button>
        </div>
      )}

      {warningBanner && (
        <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 flex items-center justify-between text-xs text-[#7A5D33]">
          <span className="flex items-center gap-2 font-medium">
            <AlertCircle className="w-4 h-4 shrink-0 text-[#C07D2B]" />
            Email delivery notice: {warningBanner}
          </span>
          <button
            type="button"
            onClick={() => setWarningBanner(null)}
            className="text-[#7A5D33] hover:underline font-semibold"
          >
            Dismiss
          </button>
        </div>
      )}

      {error && (
        <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 flex items-center justify-between text-xs text-[#9A3F2C]">
          <span className="flex items-center gap-2 font-medium">
            <AlertCircle className="w-4 h-4 shrink-0" />
            {error}
          </span>
          <Button variant="outline" size="sm" onClick={() => fetchUsers(true)}>
            Retry
          </Button>
        </div>
      )}

      {/* A. Users Overview */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <StatCard
          title="Total Admins"
          value={metrics.totalAdmins}
          description="Managed CRM administrator accounts"
          icon={Users}
          variant="navy"
        />
        <StatCard
          title="Active Admins"
          value={metrics.activeAdmins}
          description="Authorized to sign in"
          icon={UserCheck}
          variant="gold"
        />
        <StatCard
          title="Inactive Admins"
          value={metrics.inactiveAdmins}
          description="Deactivated with sessions revoked"
          icon={UserX}
          variant="default"
        />
        <StatCard
          title="Recently Created"
          value={metrics.recentAdmins}
          description="Provisioned in the last 30 days"
          icon={UserPlus}
          variant="info"
        />
      </div>

      {/* Controls Bar */}
      <Card>
        <CardContent className="p-4">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3 flex-1">
              <div className="flex-1 min-w-[200px]">
                <Input
                  type="text"
                  icon={<Search className="w-4 h-4" />}
                  placeholder="Search by name or email..."
                  value={search}
                  onChange={(e) => {
                    setSearch(e.target.value);
                    setPage(1);
                  }}
                />
              </div>

              <div className="w-full sm:w-40">
                <Select
                  aria-label="Filter by account status"
                  value={statusFilter}
                  onChange={(e) => {
                    setStatusFilter(e.target.value as 'all' | 'active' | 'inactive');
                    setPage(1);
                  }}
                >
                  <option value="all">All Statuses</option>
                  <option value="active">Active Only</option>
                  <option value="inactive">Inactive Only</option>
                </Select>
              </div>

              <div className="w-full sm:w-48">
                <Select
                  aria-label="Sort administrator accounts"
                  value={sortBy}
                  onChange={(e) => {
                    setSortBy(
                      e.target.value as
                        | 'created_desc'
                        | 'created_asc'
                        | 'last_login_desc'
                        | 'last_login_asc'
                    );
                    setPage(1);
                  }}
                >
                  <option value="created_desc">Newest Created</option>
                  <option value="created_asc">Oldest Created</option>
                  <option value="last_login_desc">Latest Login</option>
                  <option value="last_login_asc">Earliest Login</option>
                </Select>
              </div>
            </div>

            <div className="flex items-center gap-2.5 shrink-0">
              <Button
                variant="outline"
                size="md"
                onClick={() => fetchUsers(true)}
                disabled={isRefreshing}
              >
                <RefreshCw className={`w-4 h-4 ${isRefreshing ? 'animate-spin' : ''}`} />
                <span className="hidden sm:inline">Refresh</span>
              </Button>
              <Button variant="gold" size="md" onClick={() => setInviteOpen(true)}>
                <Send className="w-4 h-4" />
                <span>Invite Admin</span>
              </Button>
              <Button variant="primary" size="md" onClick={() => setCreateOpen(true)}>
                <UserPlus className="w-4 h-4" />
                <span>Create Admin</span>
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* B. Users Table */}
      <UsersTable
        users={users}
        isLoading={isLoading}
        currentPage={page}
        totalPages={totalPages}
        totalItems={totalItems}
        pageSize={pageSize}
        onPageChange={setPage}
        onView={(u) => setViewUserId(u._id)}
        onEdit={(u) => setEditUser(u)}
        onToggleStatus={(u) => setStatusUser(u)}
        onResetPassword={(u) => setResetPasswordUser(u)}
      />

      {/* Pending Invitations Section */}
      <Card>
        <CardHeader>
          <div className="flex items-center gap-2">
            <Mail className="w-4 h-4 text-[#C7A46A]" />
            <CardTitle>Administrator Invitations</CardTitle>
          </div>
          <Badge variant={pendingInviteCount > 0 ? 'gold' : 'default'}>
            {pendingInviteCount} Pending
          </Badge>
        </CardHeader>
        <CardContent className="p-0">
          {invitations.length === 0 ? (
            <div className="p-6 text-xs text-[#66625B]">
              No administrator invitations have been sent yet.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="bg-[#FBF9F5] border-b border-[#DED7CA] text-[11px] font-semibold uppercase tracking-wider text-[#66625B]">
                  <tr>
                    <th className="py-3 px-5">Email</th>
                    <th className="py-3 px-5">Status</th>
                    <th className="py-3 px-5">Created</th>
                    <th className="py-3 px-5">Expires</th>
                    <th className="py-3 px-5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#EEE8DC]">
                  {invitations.map((inv) => (
                    <tr key={inv._id} className="hover:bg-[#F6F2EA]/50 transition-colors">
                      <td className="py-3 px-5 text-xs font-medium text-[#171717]">
                        <div>{inv.email}</div>
                        {inv.resendCount > 0 && (
                          <span className="text-[10px] text-[#66625B]">
                            Resent {inv.resendCount} time{inv.resendCount === 1 ? '' : 's'}
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-5 whitespace-nowrap">
                        {inv.status === 'pending' && <Badge variant="gold">Pending</Badge>}
                        {inv.status === 'accepted' && <Badge variant="success">Accepted</Badge>}
                        {inv.status === 'revoked' && <Badge variant="danger">Revoked</Badge>}
                        {inv.status === 'expired' && <Badge variant="default">Expired</Badge>}
                      </td>
                      <td className="py-3 px-5 text-xs text-[#66625B] whitespace-nowrap">
                        {formatDate(inv.createdAt)}
                      </td>
                      <td className="py-3 px-5 text-xs text-[#66625B] whitespace-nowrap">
                        {formatDate(inv.expiresAt)}
                      </td>
                      <td className="py-3 px-5 text-right whitespace-nowrap">
                        {inv.status === 'pending' ? (
                          <div className="inline-flex items-center gap-1.5">
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() => setResendTarget(inv)}
                            >
                              <RotateCw className="w-3.5 h-3.5" />
                              <span>Resend</span>
                            </Button>
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() => setRevokeTarget(inv)}
                              className="text-[#9A3F2C] hover:bg-rose-50 hover:border-rose-200"
                            >
                              <Ban className="w-3.5 h-3.5" />
                              <span>Revoke</span>
                            </Button>
                          </div>
                        ) : (
                          <span className="text-[11px] text-[#98948D]">—</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Recent User Management Activity Log */}
      <Card>
        <CardHeader>
          <div className="flex items-center gap-2">
            <Activity className="w-4 h-4 text-[#C7A46A]" />
            <CardTitle>User Management Activity Log</CardTitle>
          </div>
          <span className="text-xs text-[#66625B]">Latest 10 audited actions</span>
        </CardHeader>
        <CardContent>
          {recentActivity.length === 0 ? (
            <p className="text-xs text-[#66625B]">No user-management events recorded yet.</p>
          ) : (
            <div className="divide-y divide-[#EEE8DC]">
              {recentActivity.map((log) => (
                <div
                  key={log._id}
                  className="py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-1 text-xs"
                >
                  <div>
                    <span className="font-semibold text-[#171717]">
                      {log.action.replace(/_/g, ' ')}
                    </span>
                    <span className="text-[#66625B] ml-2">
                      Target: <span className="text-[#171717] font-medium">{log.targetName || log.targetEmail}</span>
                    </span>
                    {log.actorName && (
                      <span className="text-[#66625B] ml-2">by {log.actorName}</span>
                    )}
                  </div>
                  <span className="text-[11px] text-[#66625B] flex items-center gap-1 shrink-0">
                    <Clock className="w-3 h-3" />
                    {formatDate(log.createdAt)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Modals */}
      <InviteAdminModal
        isOpen={inviteOpen}
        onClose={() => setInviteOpen(false)}
        onInvited={(msg, warning) => {
          showSuccess(msg, warning);
          fetchUsers(true);
        }}
      />

      <ResendInvitationModal
        invitation={resendTarget}
        onClose={() => setResendTarget(null)}
        onResent={(msg, warning) => {
          showSuccess(msg, warning);
          fetchUsers(true);
        }}
      />

      <RevokeInvitationModal
        invitation={revokeTarget}
        onClose={() => setRevokeTarget(null)}
        onRevoked={(msg) => {
          showSuccess(msg);
          fetchUsers(true);
        }}
      />

      <CreateAdminModal
        isOpen={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreated={(created) => {
          showSuccess(`Administrator account created for ${created.email}.`);
          fetchUsers(true);
        }}
      />

      <ViewAdminModal
        userId={viewUserId}
        onClose={() => setViewUserId(null)}
      />

      <EditAdminModal
        user={editUser}
        onClose={() => setEditUser(null)}
        onUpdated={(updated) => {
          showSuccess(`Updated details for ${updated.name}.`);
          fetchUsers(true);
        }}
      />

      <StatusConfirmModal
        user={statusUser}
        onClose={() => setStatusUser(null)}
        onConfirmed={(_updated, msg) => {
          showSuccess(msg);
          fetchUsers(true);
        }}
      />

      <ResetPasswordModal
        user={resetPasswordUser}
        onClose={() => setResetPasswordUser(null)}
        onResetComplete={(msg) => {
          showSuccess(msg);
          fetchUsers(true);
        }}
      />
    </div>
  );
}

export default function UsersPage() {
  return (
    <DashboardLayout
      title="User Management"
      subtitle="Provision, monitor, and control CRM Administrator accounts"
      requiredRole="super_admin"
    >
      <UsersManagementContent />
    </DashboardLayout>
  );
}
