import mongoose, { Schema, Document, Model } from 'mongoose';

export type AdminActivityAction =
  | 'ADMIN_CREATED'
  | 'ADMIN_UPDATED'
  | 'ADMIN_DEACTIVATED'
  | 'ADMIN_REACTIVATED'
  | 'ADMIN_PASSWORD_RESET'
  | 'ADMIN_PASSWORD_CHANGED'
  | 'ADMIN_INVITATION_CREATED'
  | 'ADMIN_INVITATION_RESENT'
  | 'ADMIN_INVITATION_REVOKED'
  | 'ADMIN_INVITATION_ACCEPTED'
  | 'ADMIN_PASSWORD_RESET_REQUESTED'
  | 'ADMIN_PASSWORD_RESET_COMPLETED';

export interface IAdminActivityLog extends Document {
  actorId: mongoose.Types.ObjectId;
  targetId: mongoose.Types.ObjectId;
  action: AdminActivityAction;
  metadata: Record<string, unknown>;
  createdAt: Date;
}

const AdminActivityLogSchema = new Schema<IAdminActivityLog>(
  {
    actorId: {
      type: Schema.Types.ObjectId,
      ref: 'Admin',
      required: true,
      index: true,
    },
    targetId: {
      type: Schema.Types.ObjectId,
      ref: 'Admin',
      required: true,
      index: true,
    },
    action: {
      type: String,
      enum: [
        'ADMIN_CREATED',
        'ADMIN_UPDATED',
        'ADMIN_DEACTIVATED',
        'ADMIN_REACTIVATED',
        'ADMIN_PASSWORD_RESET',
        'ADMIN_PASSWORD_CHANGED',
        'ADMIN_INVITATION_CREATED',
        'ADMIN_INVITATION_RESENT',
        'ADMIN_INVITATION_REVOKED',
        'ADMIN_INVITATION_ACCEPTED',
        'ADMIN_PASSWORD_RESET_REQUESTED',
        'ADMIN_PASSWORD_RESET_COMPLETED',
      ],
      required: true,
      index: true,
    },
    metadata: {
      type: Schema.Types.Mixed,
      default: {},
    },
  },
  {
    timestamps: { createdAt: true, updatedAt: false },
    toJSON: {
      transform(_doc, ret) {
        delete (ret as Record<string, unknown>).__v;
        return ret;
      },
    },
  }
);

AdminActivityLogSchema.index({ createdAt: -1 });
AdminActivityLogSchema.index({ targetId: 1, createdAt: -1 });

export const AdminActivityLog: Model<IAdminActivityLog> =
  mongoose.models.AdminActivityLog ||
  mongoose.model<IAdminActivityLog>('AdminActivityLog', AdminActivityLogSchema);

export default AdminActivityLog;
