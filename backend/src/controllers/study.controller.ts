import type { Request } from 'express';
import { z } from 'zod';
import {
  chatWithDocuments,
  createRevisionPlan,
  generateQuiz,
  listRevisionPlans,
  listWeakTopics,
  saveQuizAttempt,
  streamChatWithDocuments,
  validateSelectedDocuments,
} from '../services/study.service.js';
import { ApiError } from '../utils/ApiError.js';
import { asyncHandler } from '../utils/asyncHandler.js';

const documentIds = z.array(z.string().min(1)).min(1).max(5);
const chatSchema = z.object({
  documentIds,
  question: z.string().trim().min(1).max(2_000),
  history: z
    .array(
      z.object({
        role: z.enum(['user', 'assistant']),
        content: z.string().min(1).max(8_000),
      }),
    )
    .max(6)
    .default([]),
});
const quizSchema = z.object({
  documentIds,
  questionCount: z.number().int().min(3).max(15).default(5),
  topics: z.array(z.string().trim().min(1).max(100)).max(50).optional(),
});
const planSchema = z.object({
  documentIds,
  days: z.number().int().min(1).max(30).default(7),
  minutesPerDay: z.number().int().min(15).max(180).default(30),
});
const quizAttemptSchema = z.object({
  documentIds,
  answers: z.array(
    z.object({
      question: z.string().trim().min(1).max(500),
      options: z.array(z.string().min(1).max(200)).length(4),
      topic: z.string().trim().min(1).max(100),
      selectedIndex: z.number().int().min(0).max(3),
      correctIndex: z.number().int().min(0).max(3),
      supportingChunkId: z.string().min(1),
      pageNumber: z.number().int().positive(),
    }),
  ).min(1).max(15),
});

function requireUserId(request: Request): string {
  if (!request.authUserId) {
    throw new ApiError(401, 'Authentication required.');
  }
  return request.authUserId;
}

function parseBody<T>(schema: z.ZodType<T>, request: Request): T {
  const result = schema.safeParse(request.body);
  if (!result.success) {
    const body =
      typeof request.body === 'object' && request.body !== null
        ? (request.body as Record<string, unknown>)
        : {};
    const selectedIds = body.documentIds;
    if (!Array.isArray(selectedIds) || selectedIds.length === 0) {
      throw new ApiError(400, 'Select at least one study document.');
    }
    if (selectedIds.length > 5) {
      throw new ApiError(400, 'Select no more than five study documents.');
    }
    if (
      selectedIds.some(
        (id) => typeof id !== 'string' || !/^[a-f\d]{24}$/i.test(id),
      )
    ) {
      throw new ApiError(400, 'One or more selected document IDs are invalid.');
    }
    throw new ApiError(400, 'Invalid study request. Check the selected documents and options.');
  }
  return result.data;
}

export const chatController = asyncHandler(async (request, response) => {
  const input = parseBody(chatSchema, request);
  response.json({ ...(await chatWithDocuments(requireUserId(request), input)) });
});

export const streamChatController = asyncHandler(async (request, response) => {
  const input = parseBody(chatSchema, request);
  const userId = requireUserId(request);
  await validateSelectedDocuments(userId, input.documentIds);
  response.status(200).set({
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  response.flushHeaders();
  const send = (event: unknown) => {
    if (!response.destroyed && !response.writableEnded) {
      response.write(`data: ${JSON.stringify(event)}\n\n`);
    }
  };

  try {
    const result = await streamChatWithDocuments(userId, input, (text) => {
      send({ type: 'delta', text });
    });
    send({ type: 'done', ...result });
  } catch (error) {
    const message =
      error instanceof ApiError
        ? error.message
        : 'Unable to generate an answer right now. Please try again.';
    send({ type: 'error', message });
    if (!(error instanceof ApiError)) {
      const errorName = error instanceof Error ? error.name : typeof error;
      console.error('Streaming chat failed', { errorName });
    }
  } finally {
    response.end();
  }
});

export const quizController = asyncHandler(async (request, response) => {
  const input = parseBody(quizSchema, request);
  response.json(await generateQuiz(requireUserId(request), input));
});

export const saveQuizAttemptController = asyncHandler(async (request, response) => {
  const input = parseBody(quizAttemptSchema, request);
  response.status(201).json({
    attempt: await saveQuizAttempt(requireUserId(request), input),
  });
});

export const weakTopicsController = asyncHandler(async (request, response) => {
  const rawDocumentIds = request.query.documentIds;
  let documentIds: string[] | undefined;
  if (rawDocumentIds !== undefined) {
    const values =
      typeof rawDocumentIds === 'string'
        ? rawDocumentIds.split(',')
        : Array.isArray(rawDocumentIds)
          ? rawDocumentIds
          : [];
    const parsed = z.array(z.string().regex(/^[a-f\d]{24}$/i)).max(5).safeParse(values);
    if (!parsed.success) {
      throw new ApiError(400, 'Invalid document filter.');
    }
    documentIds = parsed.data;
  }
  response.json({
    topics: await listWeakTopics(requireUserId(request), documentIds),
  });
});

export const createPlanController = asyncHandler(async (request, response) => {
  const input = parseBody(planSchema, request);
  response.status(201).json({ plan: await createRevisionPlan(requireUserId(request), input) });
});

export const listPlansController = asyncHandler(async (request, response) => {
  response.json({ plans: await listRevisionPlans(requireUserId(request)) });
});
