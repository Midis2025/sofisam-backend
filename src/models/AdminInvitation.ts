import mongoose, { Schema, Document, Model } from 'mongoose';

export type InvitationStatus = 'pending' | 'accepted' | 'revoked' | 'expired';

export interface IAdminInvitation extends Document {
  email: string;
  tokenHash: string;
  role: 'admin';
  status: InvitationStatus;
  invitedBy: mongoose.Types.ObjectId;
  acceptedAdminId: mongoose.Types.ObjectId | null;
  resendCount: number;
  lastSentAt: Date;
  expiresAt: Date;
  acceptedAt: Date | null;
  revokedAt: Date | null;
  revokedBy: mongoose.Types.ObjectId | null;
  createdAt: Date;
  updatedAt: Date;
}

const AdminInvitationSchema = new Schema<IAdminInvitation>(
  {
    email: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
      match: [/^\S+@\S+\.\S+$/, 'Please enter a valid email address'],
    },
    tokenHash: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },
    role: {
      type: String,
      enum: ['admin'],
      default: 'admin',
      required: true,
    },
    status: {
      type: String,
      enum: ['pending', 'accepted', 'revoked', 'expired'],
      default: 'pending',
      required: true,
      index: true,
    },
    invitedBy: {
      type: Schema.Types.ObjectId,
      ref: 'Admin',
      required: true,
      index: true,
    },
    acceptedAdminId: {
      type: Schema.Types.ObjectId,
      ref: 'Admin',
      default: null,
    },
    resendCount: {
      type: Number,
      default: 0,
      min: 0,
    },
    lastSentAt: {
      type: Date,
      default: Date.now,
    },
    expiresAt: {
      type: Date,
      required: true,
      // Auto-purge expired records; server-side queries always enforce expiresAt > now directly
      index: { expires: 0 },
    },
    acceptedAt: {
      type: Date,
      default: null,
    },
    revokedAt: {
      type: Date,
      default: null,
    },
    revokedBy: {
      type: Schema.Types.ObjectId,
      ref: 'Admin',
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

// Atomic guarantee: at most one active pending invitation per email address
AdminInvitationSchema.index(
  { email: 1 },
  {
    unique: true,
    partialFilterExpression: { status: 'pending' },
  }
);
AdminInvitationSchema.index({ email: 1, status: 1 });
AdminInvitationSchema.index({ status: 1, createdAt: -1 });

export const AdminInvitation: Model<IAdminInvitation> =
  mongoose.models.AdminInvitation ||
  mongoose.model<IAdminInvitation>('AdminInvitation', AdminInvitationSchema);

export default AdminInvitation;
