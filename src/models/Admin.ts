import mongoose, { Schema, Document, Model } from 'mongoose';

export interface IAdmin extends Document {
  name: string;
  email: string;
  passwordHash: string;
  role: 'super_admin' | 'admin';
  isActive: boolean;
  mustChangePassword: boolean;
  createdBy: mongoose.Types.ObjectId | null;
  tokenVersion: number;
  passwordChangedAt: Date | null;
  lastLoginAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const AdminSchema = new Schema<IAdmin>(
  {
    name: {
      type: String,
      required: [true, 'Full name is required'],
      trim: true,
      minlength: [2, 'Name must be at least 2 characters long'],
      maxlength: [100, 'Name cannot exceed 100 characters'],
    },
    email: {
      type: String,
      required: [true, 'Email is required'],
      unique: true,
      trim: true,
      lowercase: true,
      match: [/^\S+@\S+\.\S+$/, 'Please enter a valid email address'],
      index: true,
    },
    passwordHash: {
      type: String,
      required: [true, 'Password hash is required'],
    },
    role: {
      type: String,
      enum: ['super_admin', 'admin'],
      default: 'admin',
      required: true,
    },
    isActive: {
      type: Boolean,
      default: true,
      index: true,
    },
    mustChangePassword: {
      type: Boolean,
      default: false,
    },
    createdBy: {
      type: Schema.Types.ObjectId,
      ref: 'Admin',
      default: null,
      index: true,
    },
    tokenVersion: {
      type: Number,
      default: 0,
      required: true,
    },
    passwordChangedAt: {
      type: Date,
      default: null,
    },
    lastLoginAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
    toJSON: {
      transform(_doc, ret) {
        delete (ret as Record<string, unknown>).passwordHash;
        delete (ret as Record<string, unknown>).__v;
        return ret;
      },
    },
  }
);

// Atomic database-level guarantee: Only ONE document with role 'super_admin' can ever exist in MongoDB
AdminSchema.index(
  { role: 1 },
  {
    unique: true,
    partialFilterExpression: { role: 'super_admin' },
  }
);

// Automatically invalidate existing sessions whenever credentials, role, or activation state change via .save()
AdminSchema.pre('save', function () {
  if (!this.isNew) {
    if (this.isModified('passwordHash')) {
      this.passwordChangedAt = new Date();
    }
    if (
      this.isModified('passwordHash') ||
      this.isModified('role') ||
      this.isModified('isActive')
    ) {
      this.tokenVersion = (typeof this.tokenVersion === 'number' ? this.tokenVersion : 0) + 1;
    }
  }
});

// Automatically enforce session invalidation for query-based updates (findOneAndUpdate,
// findByIdAndUpdate, updateOne, updateMany) without double-incrementing when callers
// like src/lib/auth.ts already specify `$inc: { tokenVersion: 1 }`.
AdminSchema.pre(['findOneAndUpdate', 'updateOne', 'updateMany'], function () {
  const rawUpdate = this.getUpdate();
  if (!rawUpdate) {
    return;
  }

  if (Array.isArray(rawUpdate)) {
    throw new Error(
      'Aggregation pipeline updates on Admin are disallowed; use standard update operators.'
    );
  }

  const update = rawUpdate as Record<string, unknown>;
  const setObj = (update.$set as Record<string, unknown> | undefined) ?? undefined;
  const unsetObj = (update.$unset as Record<string, unknown> | undefined) ?? undefined;
  const renameObj = (update.$rename as Record<string, unknown> | undefined) ?? undefined;
  const setOnInsertObj =
    (update.$setOnInsert as Record<string, unknown> | undefined) ?? undefined;

  const hasFieldInOp = (op: Record<string, unknown> | undefined, field: string): boolean =>
    Boolean(op && Object.prototype.hasOwnProperty.call(op, field));

  if (
    hasFieldInOp(unsetObj, 'tokenVersion') ||
    hasFieldInOp(unsetObj, 'passwordChangedAt') ||
    hasFieldInOp(renameObj, 'tokenVersion') ||
    hasFieldInOp(renameObj, 'passwordChangedAt')
  ) {
    throw new Error(
      'Removing or renaming tokenVersion or passwordChangedAt on Admin is forbidden.'
    );
  }

  const isFieldModified = (field: string): boolean =>
    Object.prototype.hasOwnProperty.call(update, field) ||
    hasFieldInOp(setObj, field) ||
    hasFieldInOp(unsetObj, field) ||
    hasFieldInOp(renameObj, field) ||
    hasFieldInOp(setOnInsertObj, field);

  const touchesPassword = isFieldModified('passwordHash');
  const touchesRole = isFieldModified('role');
  const touchesIsActive = isFieldModified('isActive');

  if (!touchesPassword && !touchesRole && !touchesIsActive) {
    return;
  }

  const nextSet: Record<string, unknown> = setObj ? { ...setObj } : {};

  if (touchesPassword && !hasFieldInOp(nextSet, 'passwordChangedAt') && !Object.prototype.hasOwnProperty.call(update, 'passwordChangedAt')) {
    nextSet.passwordChangedAt = new Date();
  }

  // Prevent explicit tokenVersion resets from bypassing invalidation
  if (Object.prototype.hasOwnProperty.call(update, 'tokenVersion')) {
    delete update.tokenVersion;
  }
  if (Object.prototype.hasOwnProperty.call(nextSet, 'tokenVersion')) {
    delete nextSet.tokenVersion;
  }

  if (Object.keys(nextSet).length > 0) {
    update.$set = nextSet;
  }

  const incObj = (update.$inc as Record<string, unknown> | undefined) ?? {};
  const existingInc = incObj.tokenVersion;
  // Avoid double-increment if caller (e.g. auth.ts helpers) already incremented tokenVersion
  if (typeof existingInc !== 'number' || existingInc <= 0) {
    update.$inc = { ...incObj, tokenVersion: 1 };
  }

  this.setUpdate(update);
});

AdminSchema.pre(['findOneAndReplace', 'replaceOne'], function () {
  throw new Error(
    'replaceOne/findOneAndReplace on Admin is disallowed to prevent bypassing session invalidation.'
  );
});

export const Admin: Model<IAdmin> =
  mongoose.models.Admin || mongoose.model<IAdmin>('Admin', AdminSchema);

export default Admin;
