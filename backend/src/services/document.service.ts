import { finished } from 'node:stream/promises';
import { Readable } from 'node:stream';
import { PDFParse } from 'pdf-parse';
import { performance } from 'node:perf_hooks';
import mongoose, { Types } from 'mongoose';
import { getGridFSBucket } from '../config/gridfs.js';
import { StudyDocument } from '../models/StudyDocument.js';
import { DocumentChunk } from '../models/DocumentChunk.js';
import { QuizAttempt } from '../models/QuizAttempt.js';
import { StudyPlan } from '../models/StudyPlan.js';
import { ApiError } from '../utils/ApiError.js';
import { env } from '../config/env.js';
import {
  prepareDocumentChunks,
  waitForAtlasChunkVisibility,
} from './chunk.service.js';
import { rebuildWeakTopicsForUser } from './weakTopic.service.js';

const MAX_EXTRACTED_TEXT_LENGTH = 500_000;
const MAX_FILE_SIZE = 10 * 1024 * 1024;

interface UploadedStudyFile {
  buffer: Buffer;
  originalname: string;
  mimetype: string;
  size: number;
}

export interface ExtractedPage {
  pageNumber: number;
  text: string;
}

export function validatePdfUploadMetadata(file: {
  buffer: Buffer;
  originalname: string;
  size: number;
}): void {
  if (file.size === 0 || file.buffer.length === 0) {
    throw new ApiError(400, 'The uploaded PDF is empty.');
  }
  if (file.size > MAX_FILE_SIZE || file.buffer.length > MAX_FILE_SIZE) {
    throw new ApiError(413, 'Files must be 10 MB or smaller.');
  }
  if (!file.buffer.subarray(0, 5).equals(Buffer.from('%PDF-'))) {
    throw new ApiError(400, 'The uploaded file is not a valid PDF.');
  }
}

export function isDocumentOwnedByUser(
  documentUserId: Types.ObjectId | string,
  userId: string,
): boolean {
  return documentUserId.toString() === userId;
}

export async function deleteRemainingGridFsFilesForUser(userId: string): Promise<void> {
  const bucket = getGridFSBucket();
  const remainingFiles = await bucket.find({ 'metadata.userId': userId }).toArray();
  for (const file of remainingFiles) {
    await bucket.delete(file._id);
  }
}

export async function extractPdfPages(buffer: Buffer): Promise<ExtractedPage[]> {
  const parser = new PDFParse({ data: buffer });
  try {
    const result = await parser.getText();
    if (!result.pages.length) {
      throw new ApiError(422, 'The uploaded PDF contains no readable pages.');
    }

    const pages = result.pages.map((page) => ({
      pageNumber: page.num,
      text: page.text.trim(),
    }));
    if (!pages.some((page) => page.text.length > 0)) {
      throw new ApiError(
        422,
        'This PDF appears to contain only scanned images or non-selectable text. OCR is required before it can be studied.',
      );
    }
    return pages;
  } catch (error) {
    if (error instanceof ApiError) {
      throw error;
    }
    throw new ApiError(
      422,
      'The uploaded PDF is malformed or could not be read. Export a non-password-protected PDF and try again.',
    );
  } finally {
    await parser.destroy();
  }
}

async function extractText(file: UploadedStudyFile): Promise<{
  text: string;
  pages: ExtractedPage[];
  pageCount: number;
  contentType: string;
  textTruncated: boolean;
}> {
  const filename = file.originalname.toLowerCase();
  let extractedText: string;
  let extractedPages: ExtractedPage[];
  let pageCount: number;
  let contentType: string;

  if (filename.endsWith('.pdf')) {
    validatePdfUploadMetadata(file);
    extractedPages = await extractPdfPages(file.buffer);
    pageCount = extractedPages.length;
    extractedText = extractedPages
      .map((page) => page.text)
      .filter((text) => text.length > 0)
      .join('\n\n');
    contentType = 'application/pdf';
  } else {
    if (!filename.endsWith('.txt') && !filename.endsWith('.md')) {
      throw new ApiError(400, 'Only PDF, TXT, and Markdown files are supported.');
    }

    try {
      extractedText = new TextDecoder('utf-8', { fatal: true }).decode(file.buffer);
    } catch {
      throw new ApiError(400, 'Text files must use UTF-8 encoding.');
    }

    if (extractedText.includes('\u0000')) {
      throw new ApiError(400, 'The uploaded text file contains invalid characters.');
    }
    contentType = filename.endsWith('.md') ? 'text/markdown' : 'text/plain';
    extractedPages = [{ pageNumber: 1, text: extractedText.trim() }];
    pageCount = 1;
  }

  extractedText = extractedText.trim();
  if (!extractedText) {
    throw new ApiError(422, 'No selectable text was found in this file.');
  }

  let remainingLength = MAX_EXTRACTED_TEXT_LENGTH;
  extractedPages = extractedPages
    .map((page) => {
      const text = page.text.slice(0, remainingLength);
      remainingLength = Math.max(0, remainingLength - text.length);
      return { pageNumber: page.pageNumber, text };
    })
    .filter((page) => page.text.length > 0);
  const textTruncated = extractedText.length > MAX_EXTRACTED_TEXT_LENGTH;

  return {
    text: extractedText.slice(0, MAX_EXTRACTED_TEXT_LENGTH),
    pages: extractedPages,
    pageCount,
    contentType,
    textTruncated,
  };
}

export async function createStudyDocument(
  userId: string,
  title: string,
  file: UploadedStudyFile,
) {
  console.info('Upload step: file received', {
    filename: file.originalname,
    size: file.size,
  });
  const extractionStartedAt = performance.now();
  const extracted = await extractText(file);
  console.info('Upload step: text extracted', {
    filename: file.originalname,
    pageCount: extracted.pages.length,
    textLength: extracted.text.length,
    durationMs: Math.round(performance.now() - extractionStartedAt),
  });
  const filename = file.originalname.split(/[\\/]/).at(-1)?.slice(0, 255);
  if (!filename) {
    throw new ApiError(400, 'The uploaded file must have a filename.');
  }

  const bucket = getGridFSBucket();
  const uploadStream = bucket.openUploadStream(filename, {
    contentType: extracted.contentType,
    metadata: { userId },
  });
  const gridFsStartedAt = performance.now();
  uploadStream.end(file.buffer);
  await finished(uploadStream);
  console.info('Upload step: GridFS saved', {
    gridFsId: uploadStream.id.toString(),
    durationMs: Math.round(performance.now() - gridFsStartedAt),
  });

  try {
    const databaseWriteStartedAt = performance.now();
    const document = await StudyDocument.create({
      userId: new Types.ObjectId(userId),
      title,
      filename,
      contentType: extracted.contentType,
      size: file.size,
      pageCount: extracted.pageCount,
      gridFsId: uploadStream.id,
      extractedText: extracted.text,
      extractedPages: extracted.pages,
      textTruncated: extracted.textTruncated,
      processingStatus: 'processing',
    });
    console.info('Upload step: database document inserted', {
      documentId: document._id.toString(),
      durationMs: Math.round(performance.now() - databaseWriteStartedAt),
    });

    return {
      id: document._id.toString(),
      title: document.title,
      filename: document.filename,
      contentType: document.contentType,
      size: document.size,
      pageCount: document.pageCount,
      textTruncated: document.textTruncated,
      processingStatus: document.processingStatus,
      createdAt: document.createdAt,
    };
  } catch (error) {
    await bucket.delete(uploadStream.id);
    throw error;
  }
}

function sanitizedError(error: unknown): { name: string; message: string; stack?: string } {
  const rawMessage = error instanceof Error ? error.message : String(error);
  const rawStack = error instanceof Error ? error.stack : undefined;
  const sanitize = (value: string) =>
    value
      .replaceAll(env.GEMINI_API_KEY ?? '', '[redacted]')
      .replace(/AIza[A-Za-z0-9_-]{20,}/g, '[redacted]')
      .replace(/mongodb(?:\+srv)?:\/\/[^@\s]+@[^\s]+/gi, '[redacted-mongodb-uri]');
  return {
    name: error instanceof Error ? error.name : typeof error,
    message: sanitize(rawMessage).slice(0, 2_000),
    ...(rawStack ? { stack: sanitize(rawStack).slice(0, 8_000) } : {}),
  };
}

async function processDocumentInBackground(
  userId: string,
  documentId: string,
): Promise<void> {
  const startedAt = performance.now();
  const processingStartedAt = new Date();
  const claimed = await StudyDocument.findOneAndUpdate(
    {
      _id: documentId,
      userId,
      processingStatus: 'processing',
      processingStartedAt: { $exists: false },
    },
    { $set: { processingStartedAt } },
    { new: true },
  ).lean();
  if (!claimed) return;

  try {
    const preparedChunks = await prepareDocumentChunks({
      userId,
      documentId: claimed._id,
      documentTitle: claimed.title,
      pages: claimed.extractedPages,
    });
    if (!preparedChunks.length) {
      throw new ApiError(422, 'No text chunks were created from this document.');
    }

    let chunksInserted = false;
    const session = await mongoose.startSession();
    try {
      const databaseWriteStartedAt = performance.now();
      await session.withTransaction(async () => {
        chunksInserted = false;
        const stillProcessing = await StudyDocument.findOne({
          _id: claimed._id,
          userId,
          processingStatus: 'processing',
          processingStartedAt,
        }).session(session);
        if (!stillProcessing) return;

        await DocumentChunk.insertMany(preparedChunks, { session });
        chunksInserted = true;
      });
      console.info('Upload step: chunk bulk database write complete', {
        documentId,
        chunkCount: preparedChunks.length,
        durationMs: Math.round(performance.now() - databaseWriteStartedAt),
      });
    } finally {
      await session.endSession();
    }

    if (!chunksInserted) return;

    const firstChunk = preparedChunks[0];
    if (!firstChunk) {
      throw new ApiError(502, 'The first document chunk was not available for vector indexing.');
    }
    const canContinueProcessing = async () =>
      Boolean(
        await StudyDocument.exists({
          _id: claimed._id,
          userId,
          processingStatus: 'processing',
          processingStartedAt,
        }),
      );
    const chunksVisible = await waitForAtlasChunkVisibility({
      userId: new Types.ObjectId(userId),
      documentId: claimed._id,
      queryVector: firstChunk.embedding,
      expectedChunkCount: preparedChunks.length,
      shouldContinue: canContinueProcessing,
    });
    if (!chunksVisible) return;

    const readyResult = await StudyDocument.updateOne(
      {
        _id: claimed._id,
        userId,
        processingStatus: 'processing',
        processingStartedAt,
      },
      { $set: { processingStatus: 'ready' }, $unset: { processingError: 1 } },
    );
    if (readyResult.matchedCount === 0) {
      await DocumentChunk.deleteMany({ documentId: claimed._id, userId });
      return;
    }

    console.info('Document processing finished', {
      documentId,
      processingStatus: 'ready',
      durationMs: Math.round(performance.now() - startedAt),
    });
  } catch (error) {
    const detail = sanitizedError(error);
    console.error('Document processing failed', { documentId, ...detail });
    await StudyDocument.updateOne(
      { _id: claimed._id, userId, processingStatus: 'processing' },
      {
        $set: {
          processingStatus: 'failed',
          processingError:
            error instanceof ApiError
              ? error.message.slice(0, 300)
              : 'Document processing failed. Try uploading the file again.',
        },
      },
    );
  }
}

export function queueDocumentProcessing(userId: string, documentId: string): void {
  setImmediate(() => {
    void processDocumentInBackground(userId, documentId).catch((error: unknown) => {
      console.error('Unable to queue document processing', {
        documentId,
        ...sanitizedError(error),
      });
    });
  });
}

export async function listStudyDocuments(userId: string) {
  const documents = await StudyDocument.find({ userId })
    .sort({ createdAt: -1 })
    .select('_id title filename contentType size pageCount textTruncated processingStatus processingError createdAt')
    .lean();

  const legacyDocumentIds = documents
    .filter((document) => !document.pageCount)
    .map((document) => document._id);
  const legacyPageCounts = legacyDocumentIds.length
    ? await DocumentChunk.aggregate<{ _id: Types.ObjectId; pageCount: number }>([
        {
          $match: {
            userId: new Types.ObjectId(userId),
            documentId: { $in: legacyDocumentIds },
          },
        },
        { $group: { _id: '$documentId', pageNumbers: { $addToSet: '$pageNumber' } } },
        { $project: { pageCount: { $size: '$pageNumbers' } } },
      ])
    : [];
  const legacyPageCountById = new Map(
    legacyPageCounts.map((entry) => [entry._id.toString(), entry.pageCount]),
  );

  return documents.map((document) => ({
    id: document._id.toString(),
    title: document.title,
    filename: document.filename,
    contentType: document.contentType,
    size: document.size,
    pageCount:
      document.pageCount || legacyPageCountById.get(document._id.toString()) || 0,
    textTruncated: document.textTruncated,
    processingStatus: document.processingStatus ?? 'ready',
    ...(document.processingError ? { processingError: document.processingError } : {}),
    createdAt: document.createdAt,
  }));
}

export async function deleteStudyDocument(userId: string, documentId: string) {
  if (!Types.ObjectId.isValid(documentId)) {
    throw new ApiError(400, 'Invalid document ID.');
  }

  const document = await StudyDocument.findById(documentId);
  if (!document) {
    throw new ApiError(404, 'Study document not found.');
  }
  if (!isDocumentOwnedByUser(document.userId, userId)) {
    throw new ApiError(403, 'You do not have permission to delete this document.');
  }

  const bucket = getGridFSBucket();
  let originalFile: Buffer | null = null;
  try {
    const downloadStream = bucket.openDownloadStream(document.gridFsId);
    const chunks: Buffer[] = [];
    for await (const chunk of downloadStream) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    originalFile = Buffer.concat(chunks);
  } catch {
    throw new ApiError(500, 'Unable to access the stored document file.');
  }

  try {
    await bucket.delete(document.gridFsId);
  } catch {
    throw new ApiError(500, 'Unable to delete the stored document file.');
  }

  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      await DocumentChunk.deleteMany(
        { documentId: document._id, userId: document.userId },
        { session },
      );
      const affectedPlans = await StudyPlan.find({
        userId: document.userId,
        documentIds: document._id,
      }).session(session);
      for (const plan of affectedPlans) {
        const remainingDocumentIds = plan.documentIds.filter(
          (id) => id.toString() !== document._id.toString(),
        );
        const remainingSchedule = plan.schedule
          .filter((day) => !day.focus.endsWith(`— ${document.title}`))
          .map((day) => ({
            day: day.day,
            focusMinutes: day.focusMinutes,
            focus: day.focus,
            activities: day.activities.filter(
              (activity) => !activity.includes(document.title),
            ),
          }));
        if (!remainingDocumentIds.length || !remainingSchedule.length) {
          await StudyPlan.deleteOne({ _id: plan._id }, { session });
          continue;
        }
        plan.documentIds = remainingDocumentIds;
        plan.schedule = remainingSchedule;
        await plan.save({ session });
      }
      const affectedAttempts = await QuizAttempt.find({
        userId: document.userId,
        documentIds: document._id,
      }).session(session);
      for (const attempt of affectedAttempts) {
        const hasLegacyAnswers = attempt.answers.some((answer) => !answer.documentId);
        const remainingAnswers = attempt.answers.filter(
          (answer) => answer.documentId?.toString() !== document._id.toString(),
        );
        const remainingDocumentIds = attempt.documentIds.filter(
          (id) => id.toString() !== document._id.toString(),
        );
        if (hasLegacyAnswers || remainingAnswers.length === 0 || remainingDocumentIds.length === 0) {
          await QuizAttempt.deleteOne({ _id: attempt._id }, { session });
          continue;
        }
        attempt.answers = remainingAnswers;
        attempt.documentIds = remainingDocumentIds;
        attempt.questionCount = remainingAnswers.length;
        attempt.score = remainingAnswers.filter((answer) => answer.isCorrect).length;
        await attempt.save({ session });
      }

      await rebuildWeakTopicsForUser(document.userId, session);
      await StudyDocument.deleteOne(
        { _id: document._id, userId: document.userId },
        { session },
      );
    });
  } catch (error) {
    if (!originalFile) {
      throw new ApiError(500, 'Unable to restore the document file after deletion cleanup failed.');
    }
    const restoreStream = bucket.openUploadStreamWithId(
      document.gridFsId,
      document.filename,
      { contentType: document.contentType, metadata: { userId: document.userId.toString() } },
    );
    Readable.from(originalFile).pipe(restoreStream);
    await finished(restoreStream);
    throw error;
  } finally {
    await session.endSession();
  }
}
