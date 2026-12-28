import mongoose, { Schema, Document, Model } from 'mongoose';

export type PasswordResetStatus = 'pending' | 'used' | 'invalidated';

export interface IAdminPasswordReset extends Document {
  adminId: mongoose.Types.ObjectId;
  email: string;
  tokenHash: string;
  status: PasswordResetStatus;
  expiresAt: Date;
  usedAt: Date | null;
  requestedIp: string | null;
  createdAt: Date;
  updatedAt: Date;
}

const AdminPasswordResetSchema = new Schema<IAdminPasswordReset>(
  {
    adminId: {
      type: Schema.Types.ObjectId,
      ref: 'Admin',
      required: true,
      index: true,
    },
    email: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
      index: true,
    },
    tokenHash: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },
    status: {
      type: String,
      enum: ['pending', 'used', 'invalidated'],
      default: 'pending',
      required: true,
      index: true,
    },
    expiresAt: {
      type: Date,
      required: true,
      // Auto-purge expired records; server-side checks always enforce expiresAt > now directly
      index: { expires: 0 },
    },
    usedAt: {
      type: Date,
      default: null,
    },
    requestedIp: {
      type: String,
      default: null,
    },
  },
  {
    timestamps: true,
    toJSON: {
      transform(_doc, ret) {
        delete (ret as Record<string, unknown>).tokenHash;
        delete (ret as Record<string, unknown>).__v;
        return ret;
      },
    },
  }
);

AdminPasswordResetSchema.index({ adminId: 1, status: 1 });

export const AdminPasswordReset: Model<IAdminPasswordReset> =
  mongoose.models.AdminPasswordReset ||
  mongoose.model<IAdminPasswordReset>('AdminPasswordReset', AdminPasswordResetSchema);

export default AdminPasswordReset;
