import type { Request, Response } from 'express';
import { z } from 'zod';
import {
  createStudyDocument,
  deleteStudyDocument,
  listStudyDocuments,
  queueDocumentProcessing,
} from '../services/document.service.js';
import { ApiError } from '../utils/ApiError.js';
import { asyncHandler } from '../utils/asyncHandler.js';

const uploadSchema = z.object({
  title: z.string().trim().min(1).max(100).optional(),
});

function requireUserId(request: Request): string {
  if (!request.authUserId) {
    throw new ApiError(401, 'Authentication required.');
  }
  return request.authUserId;
}

export const listDocumentsController = asyncHandler(async (request, response) => {
  response.json({ documents: await listStudyDocuments(requireUserId(request)) });
});

export const uploadDocumentController = asyncHandler(async (request, response) => {
  const userId = requireUserId(request);
  const parsed = uploadSchema.safeParse(request.body);
  if (!parsed.success) {
    throw new ApiError(400, 'Document title must be between 1 and 100 characters.');
  }
  if (!request.file) {
    throw new ApiError(400, 'Choose a PDF, TXT, or Markdown file to upload.');
  }

  const title =
    parsed.data.title ||
    request.file.originalname.split(/[\\/]/).at(-1)?.replace(/\.[^.]+$/, '') ||
    'Study document';
  const document = await createStudyDocument(userId, title, request.file);
  response.status(202).json({ document });
  queueDocumentProcessing(userId, document.id);
});

export const deleteDocumentController = asyncHandler(async (request, response) => {
  const documentId = request.params.documentId;
  if (typeof documentId !== 'string') {
    throw new ApiError(400, 'Invalid document ID.');
  }
  await deleteStudyDocument(requireUserId(request), documentId);
  response.status(204).end();
});
