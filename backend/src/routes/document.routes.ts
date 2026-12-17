import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import multer from 'multer';
import { requireAuth } from '../middleware/requireAuth.js';
import {
  deleteDocumentController,
  listDocumentsController,
  uploadDocumentController,
} from '../controllers/document.controller.js';
import { ApiError } from '../utils/ApiError.js';

const router = Router();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024, files: 1 },
  fileFilter: (_request, file, callback) => {
    const filename = file.originalname.toLowerCase();
    if (
      filename.endsWith('.pdf') ||
      filename.endsWith('.txt') ||
      filename.endsWith('.md')
    ) {
      callback(null, true);
      return;
    }
    callback(new ApiError(400, 'Only PDF, TXT, and Markdown files are supported.'));
  },
});
const uploadLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { message: 'Too many upload attempts. Try again later.' },
});

router.use(requireAuth);
router.get('/', listDocumentsController);
router.post(
  '/',
  uploadLimiter,
  (request, response, next) => {
    upload.single('file')(request, response, (error: unknown) => {
      if (error instanceof multer.MulterError) {
        const statusCode = error.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
        const message =
          error.code === 'LIMIT_FILE_SIZE'
            ? 'Files must be 10 MB or smaller.'
            : 'Unable to upload this file.';
        next(new ApiError(statusCode, message));
        return;
      }
      next(error);
    });
  },
  uploadDocumentController,
);
router.delete('/:documentId', deleteDocumentController);

export default router;
