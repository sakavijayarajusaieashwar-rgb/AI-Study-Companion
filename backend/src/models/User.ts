import { Schema, model } from 'mongoose';

export type AppearanceTheme = 'light' | 'dark' | 'system';

export interface StudyPreferencesRecord {
  defaultQuizQuestionCount: 5 | 10 | 15;
  defaultRevisionDays: number;
  defaultRevisionMinutes: number;
}

export interface UserRecord {
  name: string;
  email: string;
  passwordHash: string;
  appearanceTheme: AppearanceTheme;
  studyPreferences: StudyPreferencesRecord;
  accountStatus: 'active' | 'deleting';
  createdAt: Date;
}

const userSchema = new Schema<UserRecord>(
  {
    name: { type: String, required: true, trim: true, maxlength: 100 },
    email: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
      maxlength: 254,
    },
    passwordHash: { type: String, required: true, select: false },
    appearanceTheme: {
      type: String,
      enum: ['light', 'dark', 'system'],
      default: 'system',
      required: true,
    },
    studyPreferences: {
      defaultQuizQuestionCount: {
        type: Number,
        enum: [5, 10, 15],
        default: 5,
      },
      defaultRevisionDays: { type: Number, min: 1, max: 30, default: 7 },
      defaultRevisionMinutes: { type: Number, min: 15, max: 180, default: 30 },
    },
    accountStatus: {
      type: String,
      enum: ['active', 'deleting'],
      default: 'active',
      required: true,
    },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

export const User = model<UserRecord>('User', userSchema);
