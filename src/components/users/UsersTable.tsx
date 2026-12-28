'use client';

import React from 'react';
import {
  Eye,
  Edit3,
  KeyRound,
  UserCheck,
  UserX,
  ChevronLeft,
  ChevronRight,
  Mail,
} from 'lucide-react';
import { AdminUser } from '@/types';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { formatDate, formatDateOnly } from '@/lib/utils';

interface UsersTableProps {
  users: AdminUser[];
  isLoading: boolean;
  currentPage: number;
  totalPages: number;
  totalItems: number;
  pageSize: number;
  onPageChange: (page: number) => void;
  onView: (user: AdminUser) => void;
  onEdit: (user: AdminUser) => void;
  onToggleStatus: (user: AdminUser) => void;
  onResetPassword: (user: AdminUser) => void;
}

export function UsersTable({
  users,
  isLoading,
  currentPage,
  totalPages,
  totalItems,
  pageSize,
  onPageChange,
  onView,
  onEdit,
  onToggleStatus,
  onResetPassword,
}: UsersTableProps) {
  if (isLoading) {
    return (
      <div className="bg-white rounded-xl border border-[#DED7CA] p-6 space-y-3">
        {[1, 2, 3, 4].map((row) => (
          <div
            key={row}
            className="h-12 rounded-lg bg-[#F6F2EA] animate-pulse"
          />
        ))}
      </div>
    );
  }

  return (
    <div className="bg-white rounded-xl border border-[#DED7CA] shadow-[0_1px_3px_rgba(40,30,15,0.03)] overflow-hidden">
      <div className="overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead className="bg-[#FBF9F5] border-b border-[#DED7CA] text-[11px] font-semibold uppercase tracking-wider text-[#66625B]">
            <tr>
              <th className="py-3.5 px-5">Name</th>
              <th className="py-3.5 px-5">Email</th>
              <th className="py-3.5 px-5">Role</th>
              <th className="py-3.5 px-5">Status</th>
              <th className="py-3.5 px-5">Created</th>
              <th className="py-3.5 px-5">Last Login</th>
              <th className="py-3.5 px-5 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#EEE8DC] bg-white">
            {users.length === 0 ? (
              <tr>
                <td colSpan={7} className="py-12 text-center">
                  <div className="max-w-xs mx-auto">
                    <p className="text-sm font-semibold text-[#171717]">No administrator accounts found</p>
                    <p className="text-xs text-[#66625B] mt-1">
                      Create an Admin account or adjust your search and status filters.
                    </p>
                  </div>
                </td>
              </tr>
            ) : (
              users.map((user) => (
                <tr key={user._id} className="hover:bg-[#F6F2EA]/60 transition-colors">
                  <td className="py-3.5 px-5">
                    <div className="font-semibold text-[#171717]">{user.name}</div>
                    {user.mustChangePassword && (
                      <span className="text-[10px] text-[#C07D2B] font-medium">
                        Password rotation pending
                      </span>
                    )}
                  </td>
                  <td className="py-3.5 px-5 text-xs text-[#171717]">
                    <span className="inline-flex items-center gap-1.5">
                      <Mail className="w-3.5 h-3.5 text-[#C7A46A] shrink-0" />
                      <span>{user.email}</span>
                    </span>
                  </td>
                  <td className="py-3.5 px-5 whitespace-nowrap">
                    <Badge variant="navy">Admin</Badge>
                  </td>
                  <td className="py-3.5 px-5 whitespace-nowrap">
                    {user.isActive ? (
                      <Badge variant="success">
                        <span className="w-1.5 h-1.5 rounded-full bg-[#2B6B48] mr-1.5" />
                        Active
                      </Badge>
                    ) : (
                      <Badge variant="default">Inactive</Badge>
                    )}
                  </td>
                  <td className="py-3.5 px-5 text-xs text-[#66625B] whitespace-nowrap">
                    {formatDateOnly(user.createdAt)}
                  </td>
                  <td className="py-3.5 px-5 text-xs text-[#66625B] whitespace-nowrap">
                    {user.lastLoginAt ? formatDate(user.lastLoginAt) : 'Never'}
                  </td>
                  <td className="py-3.5 px-5 text-right whitespace-nowrap">
                    <div className="inline-flex items-center justify-end gap-1.5">
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => onView(user)}
                        title="View account details"
                      >
                        <Eye className="w-3.5 h-3.5" />
                        <span className="hidden xl:inline">View</span>
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => onEdit(user)}
                        title="Edit details"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                        <span className="hidden xl:inline">Edit</span>
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => onResetPassword(user)}
                        title="Reset password"
                      >
                        <KeyRound className="w-3.5 h-3.5" />
                        <span className="hidden xl:inline">Reset</span>
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => onToggleStatus(user)}
                        className={
                          user.isActive
                            ? 'text-[#9A3F2C] hover:bg-rose-50 hover:border-rose-200'
                            : 'text-[#2B6B48] hover:bg-emerald-50 hover:border-emerald-200'
                        }
                        title={user.isActive ? 'Deactivate account' : 'Reactivate account'}
                      >
                        {user.isActive ? (
                          <>
                            <UserX className="w-3.5 h-3.5" />
                            <span className="hidden xl:inline">Deactivate</span>
                          </>
                        ) : (
                          <>
                            <UserCheck className="w-3.5 h-3.5" />
                            <span className="hidden xl:inline">Reactivate</span>
                          </>
                        )}
                      </Button>
                    </div>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {/* Pagination Footer */}
      <div className="flex flex-col sm:flex-row items-center justify-between border-t border-[#DED7CA] bg-[#FBF9F5] px-5 py-3 text-xs text-[#66625B] gap-3">
        <div>
          Showing{' '}
          <span className="font-semibold text-[#171717]">
            {totalItems === 0 ? 0 : (currentPage - 1) * pageSize + 1}
          </span>{' '}
          to{' '}
          <span className="font-semibold text-[#171717]">
            {Math.min(currentPage * pageSize, totalItems)}
          </span>{' '}
          of <span className="font-semibold text-[#171717]">{totalItems}</span> administrators
        </div>

        <div className="flex items-center gap-1.5">
          <Button
            variant="outline"
            size="sm"
            onClick={() => onPageChange(currentPage - 1)}
            disabled={currentPage <= 1}
          >
            <ChevronLeft className="w-3.5 h-3.5" />
            Previous
          </Button>
          <span className="px-2 text-xs font-medium text-[#171717]">
            Page {currentPage} of {totalPages}
          </span>
          <Button
            variant="outline"
            size="sm"
            onClick={() => onPageChange(currentPage + 1)}
            disabled={currentPage >= totalPages}
          >
            Next
            <ChevronRight className="w-3.5 h-3.5" />
          </Button>
        </div>
      </div>
    </div>
  );
}
