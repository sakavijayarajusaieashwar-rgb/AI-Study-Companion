import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import {
  chatController,
  createPlanController,
  listPlansController,
  quizController,
  saveQuizAttemptController,
  streamChatController,
  weakTopicsController,
} from '../controllers/study.controller.js';
import { requireAuth } from '../middleware/requireAuth.js';

const router = Router();
const studyLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { message: 'Too many study requests. Try again later.' },
});

router.use(requireAuth, studyLimiter);
router.post('/chat', chatController);
router.post('/chat/stream', streamChatController);
router.post('/quiz', quizController);
router.post('/quiz/attempt', saveQuizAttemptController);
router.get('/weak-topics', weakTopicsController);
router.get('/plans', listPlansController);
router.post('/plans', createPlanController);

export default router;
