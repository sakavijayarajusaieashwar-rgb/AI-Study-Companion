import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import {
  accountStatsController,
  deleteAccountController,
  exportController,
  loginController,
  meController,
  passwordController,
  preferencesController,
  profileController,
  signupController,
} from '../controllers/auth.controller.js';
import { requireAuth } from '../middleware/requireAuth.js';

const authRouter = Router();
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { message: 'Too many authentication attempts. Try again later.' },
});
const passwordLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { message: 'Too many password changes. Try again later.' },
});
const accountDeletionLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 3,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { message: 'Too many account deletion attempts. Try again later.' },
});

authRouter.post('/signup', authLimiter, signupController);
authRouter.post('/login', authLimiter, loginController);
authRouter.get('/me', requireAuth, meController);
authRouter.patch('/profile', requireAuth, profileController);
authRouter.patch('/password', requireAuth, passwordLimiter, passwordController);
authRouter.patch('/preferences', requireAuth, preferencesController);
authRouter.get('/stats', requireAuth, accountStatsController);
authRouter.get('/export', requireAuth, exportController);
authRouter.delete('/account', requireAuth, accountDeletionLimiter, deleteAccountController);

export default authRouter;
