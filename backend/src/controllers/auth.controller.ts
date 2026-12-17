import type { Request, Response } from 'express';
import { z } from 'zod';
import {
  changePassword,
  deleteUserAccount,
  exportUserData,
  getAccountStats,
  getCurrentUser,
  login,
  signup,
  updateProfile,
  updateStudyPreferences,
} from '../services/auth.service.js';
import { ApiError } from '../utils/ApiError.js';
import { asyncHandler } from '../utils/asyncHandler.js';

const credentialsSchema = z.object({
  email: z.string().trim().email().max(254).transform((email) => email.toLowerCase()),
  password: z
    .string()
    .min(8)
    .max(72)
    .refine((password) => Buffer.byteLength(password, 'utf8') <= 72),
});

const signupSchema = credentialsSchema.extend({
  name: z.string().trim().min(1).max(100),
});
const profileSchema = z.object({
  name: z.string().trim().min(1).max(100),
});
const passwordSchema = z.object({
  currentPassword: z.string().min(8).max(72)
    .refine((password) => Buffer.byteLength(password, 'utf8') <= 72),
  newPassword: z.string().min(8).max(72)
    .refine((password) => Buffer.byteLength(password, 'utf8') <= 72),
  confirmPassword: z.string().min(8).max(72),
}).refine((body) => body.newPassword === body.confirmPassword, {
  path: ['confirmPassword'],
  message: 'New password confirmation does not match.',
});
const preferencesSchema = z.object({
  appearanceTheme: z.enum(['light', 'dark', 'system']),
  studyPreferences: z.object({
    defaultQuizQuestionCount: z.union([z.literal(5), z.literal(10), z.literal(15)]),
    defaultRevisionDays: z.number().int().min(1).max(30),
    defaultRevisionMinutes: z.number().int().min(15).max(180),
  }),
});
const deleteAccountSchema = z.object({
  confirmation: z.string().trim().min(1).max(254),
});

function parsedBody<T>(schema: z.ZodType<T>, request: Request): T {
  return schema.parse(request.body);
}

export const signupController = asyncHandler(async (request, response) => {
  const body = parsedBody(signupSchema, request);
  const result = await signup(body.name, body.email, body.password);
  response.status(201).json(result);
});

export const loginController = asyncHandler(async (request, response) => {
  const body = parsedBody(credentialsSchema, request);
  const result = await login(body.email, body.password);
  response.json(result);
});

export const meController = asyncHandler(async (request, response) => {
  if (!request.authUserId) {
    throw new ApiError(401, 'Authentication required');
  }
  response.json({ user: await getCurrentUser(request.authUserId) });
});

export const profileController = asyncHandler(async (request, response) => {
  const body = profileSchema.parse(request.body);
  if (!request.authUserId) throw new ApiError(401, 'Authentication required.');
  response.json({ user: await updateProfile(request.authUserId, body.name) });
});

export const passwordController = asyncHandler(async (request, response) => {
  const body = passwordSchema.parse(request.body);
  if (!request.authUserId) throw new ApiError(401, 'Authentication required.');
  await changePassword(request.authUserId, body.currentPassword, body.newPassword);
  response.json({ message: 'Password updated.' });
});

export const preferencesController = asyncHandler(async (request, response) => {
  const body = preferencesSchema.parse(request.body);
  if (!request.authUserId) throw new ApiError(401, 'Authentication required.');
  response.json({ user: await updateStudyPreferences(request.authUserId, body) });
});

export const accountStatsController = asyncHandler(async (request, response) => {
  if (!request.authUserId) throw new ApiError(401, 'Authentication required.');
  response.json({ stats: await getAccountStats(request.authUserId) });
});

export const exportController = asyncHandler(async (request, response) => {
  if (!request.authUserId) throw new ApiError(401, 'Authentication required.');
  response
    .attachment('study-companion-export.json')
    .type('application/json')
    .send(await exportUserData(request.authUserId));
});

export const deleteAccountController = asyncHandler(async (request, response) => {
  const body = deleteAccountSchema.parse(request.body);
  if (!request.authUserId) throw new ApiError(401, 'Authentication required.');
  await deleteUserAccount(request.authUserId, body.confirmation);
  response.status(204).end();
});
