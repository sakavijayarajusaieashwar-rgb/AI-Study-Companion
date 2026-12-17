import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { env } from '../config/env.js';
import { DocumentChunk } from '../models/DocumentChunk.js';
import { QuizAttempt } from '../models/QuizAttempt.js';
import { StudyDocument } from '../models/StudyDocument.js';
import { StudyPlan } from '../models/StudyPlan.js';
import { User, type AppearanceTheme, type StudyPreferencesRecord } from '../models/User.js';
import { WeakTopic } from '../models/WeakTopic.js';
import { ApiError } from '../utils/ApiError.js';
import {
  deleteRemainingGridFsFilesForUser,
  deleteStudyDocument,
} from './document.service.js';

export interface PublicUser {
  id: string;
  name: string;
  email: string;
  createdAt: string;
  appearanceTheme: AppearanceTheme;
  studyPreferences: StudyPreferencesRecord;
}

export interface AuthResult {
  token: string;
  user: PublicUser;
}

function toPublicUser(user: {
  _id: { toString(): string };
  name: string;
  email: string;
  createdAt: Date;
  appearanceTheme?: AppearanceTheme;
  studyPreferences?: Partial<StudyPreferencesRecord>;
}): PublicUser {
  return {
    id: user._id.toString(),
    name: user.name,
    email: user.email,
    createdAt: user.createdAt.toISOString(),
    appearanceTheme: user.appearanceTheme ?? 'system',
    studyPreferences: {
      defaultQuizQuestionCount: user.studyPreferences?.defaultQuizQuestionCount ?? 5,
      defaultRevisionDays: user.studyPreferences?.defaultRevisionDays ?? 7,
      defaultRevisionMinutes: user.studyPreferences?.defaultRevisionMinutes ?? 30,
    },
  };
}

function createToken(userId: string): string {
  return jwt.sign({}, env.JWT_SECRET, { subject: userId, expiresIn: '7d' });
}

export async function signup(
  name: string,
  email: string,
  password: string,
): Promise<AuthResult> {
  const passwordHash = await bcrypt.hash(password, 12);
  const user = await User.create({ name, email, passwordHash });

  return { token: createToken(user._id.toString()), user: toPublicUser(user) };
}

export async function login(email: string, password: string): Promise<AuthResult> {
  const user = await User.findOne({
    email,
    accountStatus: { $ne: 'deleting' },
  }).select('+passwordHash');
  if (!user || !(await bcrypt.compare(password, user.passwordHash))) {
    throw new ApiError(401, 'Invalid email or password');
  }

  return { token: createToken(user._id.toString()), user: toPublicUser(user) };
}

export async function getCurrentUser(userId: string): Promise<PublicUser> {
  const user = await User.findOne({ _id: userId, accountStatus: { $ne: 'deleting' } });
  if (!user) {
    throw new ApiError(401, 'User account no longer exists');
  }

  return toPublicUser(user);
}

export async function updateProfile(userId: string, name: string): Promise<PublicUser> {
  const user = await User.findOneAndUpdate(
    { _id: userId, accountStatus: { $ne: 'deleting' } },
    { $set: { name } },
    { new: true, runValidators: true },
  );
  if (!user) throw new ApiError(401, 'User account no longer exists.');
  return toPublicUser(user);
}

export async function updateStudyPreferences(
  userId: string,
  input: { appearanceTheme: AppearanceTheme; studyPreferences: StudyPreferencesRecord },
): Promise<PublicUser> {
  const user = await User.findOneAndUpdate(
    { _id: userId, accountStatus: { $ne: 'deleting' } },
    { $set: input },
    { new: true, runValidators: true },
  );
  if (!user) throw new ApiError(401, 'User account no longer exists.');
  return toPublicUser(user);
}

export async function changePassword(
  userId: string,
  currentPassword: string,
  newPassword: string,
): Promise<void> {
  const user = await User.findOne({
    _id: userId,
    accountStatus: { $ne: 'deleting' },
  }).select('+passwordHash');
  if (!user) throw new ApiError(401, 'User account no longer exists.');
  if (!(await bcrypt.compare(currentPassword, user.passwordHash))) {
    throw new ApiError(400, 'Current password is incorrect.');
  }
  if (await bcrypt.compare(newPassword, user.passwordHash)) {
    throw new ApiError(400, 'Choose a new password different from your current password.');
  }

  user.passwordHash = await bcrypt.hash(newPassword, 12);
  await user.save();
}

export async function getAccountStats(userId: string) {
  const filter = { userId };
  const [documents, quizzes, plans] = await Promise.all([
    StudyDocument.countDocuments(filter),
    QuizAttempt.countDocuments(filter),
    StudyPlan.countDocuments(filter),
  ]);
  return { documents, quizzes, plans };
}

export async function exportUserData(userId: string) {
  const account = await getCurrentUser(userId);
  const [documents, quizAttempts, weakTopics, studyPlans] = await Promise.all([
    StudyDocument.find({ userId })
      .select('-gridFsId -processingStartedAt -__v')
      .lean(),
    QuizAttempt.find({ userId }).select('-__v').lean(),
    WeakTopic.find({ userId }).select('-__v').lean(),
    StudyPlan.find({ userId }).select('-__v').lean(),
  ]);
  return {
    format: 'ai-study-companion-export-v1',
    exportedAt: new Date().toISOString(),
    account,
    documents,
    quizAttempts,
    weakTopics,
    studyPlans,
  };
}

export async function deleteUserAccount(userId: string, confirmation: string): Promise<void> {
  const user = await User.findOne({
    _id: userId,
    accountStatus: { $ne: 'deleting' },
  });
  if (!user) throw new ApiError(401, 'User account no longer exists.');
  if (confirmation.trim().toLowerCase() !== user.email.toLowerCase()) {
    throw new ApiError(400, 'Type your account email exactly to confirm deletion.');
  }

  const claimed = await User.findOneAndUpdate(
    { _id: userId, accountStatus: { $ne: 'deleting' } },
    { $set: { accountStatus: 'deleting' } },
    { new: true },
  );
  if (!claimed) throw new ApiError(409, 'Account deletion is already in progress.');

  try {
    const documents = await StudyDocument.find({ userId }).select('_id').lean();
    for (const document of documents) {
      await deleteStudyDocument(userId, document._id.toString());
    }
    await deleteRemainingGridFsFilesForUser(userId);

    await Promise.all([
      DocumentChunk.deleteMany({ userId }),
      QuizAttempt.deleteMany({ userId }),
      WeakTopic.deleteMany({ userId }),
      StudyPlan.deleteMany({ userId }),
    ]);

    const result = await User.deleteOne({ _id: userId, accountStatus: 'deleting' });
    if (result.deletedCount !== 1) {
      throw new ApiError(409, 'Account deletion could not be completed.');
    }
  } catch (error) {
    await User.updateOne(
      { _id: userId, accountStatus: 'deleting' },
      { $set: { accountStatus: 'active' } },
    );
    throw error;
  }
}
