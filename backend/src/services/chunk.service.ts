import { GoogleGenAI } from '@google/genai';
import { performance } from 'node:perf_hooks';
import mongoose, { Types } from 'mongoose';
import { env } from '../config/env.js';
import { DocumentChunk } from '../models/DocumentChunk.js';
import { ApiError } from '../utils/ApiError.js';

const CHUNK_SIZE = 1_200;
const CHUNK_OVERLAP = 150;
const EMBEDDING_BATCH_SIZE = 20;
const EMBEDDING_PARALLELISM = 2;
const EMBEDDING_MAX_ATTEMPTS = 4;
const VECTOR_SEARCH_INDEX = 'document_chunks_vector';
const EMBEDDING_DIMENSIONS = 768;
const ATLAS_VISIBILITY_TIMEOUT_MS = 30_000;
const ATLAS_VISIBILITY_POLL_MS = 1_000;

export interface ExtractedPageChunkSource {
  pageNumber: number;
  text: string;
}

function getEmbeddingClient(): GoogleGenAI {
  if (!env.GEMINI_API_KEY) {
    throw new ApiError(
      503,
      'AI features need a Gemini API key. Add GEMINI_API_KEY to backend/.env.',
    );
  }
  return new GoogleGenAI({
    apiKey: env.GEMINI_API_KEY,
    httpOptions: { timeout: env.GEMINI_TIMEOUT_MS },
  });
}

export function chunkPages(pages: ExtractedPageChunkSource[]): Array<{
  pageNumber: number;
  text: string;
}> {
  const chunks: Array<{ pageNumber: number; text: string }> = [];

  for (const page of pages) {
    const text = page.text.trim();
    if (!text) continue;

    if (text.length <= CHUNK_SIZE) {
      chunks.push({ pageNumber: page.pageNumber, text });
      continue;
    }

    let start = 0;
    while (start < text.length) {
      const end = Math.min(start + CHUNK_SIZE, text.length);
      chunks.push({
        pageNumber: page.pageNumber,
        text: text.slice(start, end).trim(),
      });
      if (end === text.length) break;
      start = end - CHUNK_OVERLAP;
    }
  }

  return chunks;
}

async function embedContents(
  texts: string[],
  taskType: 'RETRIEVAL_DOCUMENT' | 'RETRIEVAL_QUERY',
): Promise<number[][]> {
  if (!texts.length) return [];

  const client = getEmbeddingClient();
  let response;
  for (let attempt = 0; ; attempt += 1) {
    try {
      response = await client.models.embedContent({
        model: env.GEMINI_EMBEDDING_MODEL,
        contents: texts,
        config: {
          taskType,
          outputDimensionality: EMBEDDING_DIMENSIONS,
        },
      });
      break;
    } catch (error) {
      const status =
        typeof error === 'object' && error !== null && 'status' in error &&
        typeof error.status === 'number'
          ? error.status
          : typeof error === 'object' && error !== null && 'statusCode' in error &&
              typeof error.statusCode === 'number'
            ? error.statusCode
            : undefined;
      if ((status !== 429 && status !== 503) || attempt + 1 >= EMBEDDING_MAX_ATTEMPTS) {
        if (status === 503) throw new ApiError(503, 'AI is busy, try again.');
        if (status === 429) throw new ApiError(429, 'AI request limit reached. Try again later.');
        throw error;
      }
      const delayMs = 500 * 2 ** attempt;
      console.warn('Embedding request temporarily unavailable; retrying', {
        status,
        attempt: attempt + 1,
        delayMs,
      });
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }

  if (!response.embeddings || response.embeddings.length !== texts.length) {
    throw new ApiError(502, 'The embedding provider returned an incomplete response.');
  }

  return response.embeddings.map((embedding) => {
    const values = embedding.values;
    if (!values || values.length === 0) {
      throw new ApiError(502, 'The embedding provider returned an empty embedding.');
    }
    return values;
  });
}

async function embedTexts(texts: string[]): Promise<number[][]> {
  return embedContents(texts, 'RETRIEVAL_DOCUMENT');
}

export interface PreparedDocumentChunk {
  userId: Types.ObjectId;
  documentId: Types.ObjectId;
  documentTitle: string;
  chunkIndex: number;
  pageNumber: number;
  text: string;
  embedding: number[];
}

export async function prepareDocumentChunks(input: {
  userId: string;
  documentId: Types.ObjectId;
  documentTitle: string;
  pages: ExtractedPageChunkSource[];
}): Promise<PreparedDocumentChunk[]> {
  const chunkingStartedAt = performance.now();
  const chunks = chunkPages(input.pages);
  if (!chunks.length) return [];
  console.info('Upload step: chunking complete', {
    documentId: input.documentId.toString(),
    chunkCount: chunks.length,
    durationMs: Math.round(performance.now() - chunkingStartedAt),
  });

  const batches: Array<{ offset: number; texts: string[] }> = [];
  for (let offset = 0; offset < chunks.length; offset += EMBEDDING_BATCH_SIZE) {
    batches.push({
      offset,
      texts: chunks.slice(offset, offset + EMBEDDING_BATCH_SIZE).map((chunk) => chunk.text),
    });
  }
  const embeddingsByBatch: number[][][] = Array.from({ length: batches.length }, () => []);
  let nextBatch = 0;
  const worker = async () => {
    while (nextBatch < batches.length) {
      const batchIndex = nextBatch;
      nextBatch += 1;
      const batch = batches[batchIndex];
      if (!batch) continue;

      const embeddingStartedAt = performance.now();
      embeddingsByBatch[batchIndex] = await embedTexts(batch.texts);
      console.info('Upload step: embeddings created', {
        documentId: input.documentId.toString(),
        embeddingCount: batch.texts.length,
        offset: batch.offset,
        durationMs: Math.round(performance.now() - embeddingStartedAt),
      });
    }
  };
  await Promise.all(
    Array.from(
      { length: Math.min(EMBEDDING_PARALLELISM, batches.length) },
      () => worker(),
    ),
  );

  const prepared: PreparedDocumentChunk[] = [];
  for (let batchIndex = 0; batchIndex < batches.length; batchIndex += 1) {
    const batch = batches[batchIndex];
    const embeddings = embeddingsByBatch[batchIndex];
    if (!batch || !embeddings) continue;
    for (let index = 0; index < batch.texts.length; index += 1) {
      const chunk = chunks[batch.offset + index];
      const embedding = embeddings[index];
      if (!chunk || !embedding) {
        throw new ApiError(502, 'The embedding provider returned an incomplete response.');
      }
      prepared.push({
        userId: new Types.ObjectId(input.userId),
        documentId: input.documentId,
        documentTitle: input.documentTitle,
        chunkIndex: batch.offset + index,
        pageNumber: chunk.pageNumber,
        text: chunk.text,
        embedding,
      });
    }
  }
  return prepared;
}

export async function deleteDocumentChunks(
  documentId: Types.ObjectId,
  userId?: Types.ObjectId,
): Promise<void> {
  await DocumentChunk.deleteMany({
    documentId,
    ...(userId ? { userId } : {}),
  });
}

export function cosineSimilarity(left: number[], right: number[]): number {
  if (left.length !== right.length || left.length === 0) return -1;

  let dot = 0;
  let leftMagnitude = 0;
  let rightMagnitude = 0;
  for (let index = 0; index < left.length; index += 1) {
    dot += (left[index] ?? 0) * (right[index] ?? 0);
    leftMagnitude += (left[index] ?? 0) ** 2;
    rightMagnitude += (right[index] ?? 0) ** 2;
  }
  if (leftMagnitude === 0 || rightMagnitude === 0) return -1;
  return dot / (Math.sqrt(leftMagnitude) * Math.sqrt(rightMagnitude));
}

export function isChunkAccessibleToUser(
  chunkUserId: Types.ObjectId | string,
  chunkDocumentId: Types.ObjectId | string,
  userId: string,
  documentIds: string[],
): boolean {
  return (
    chunkUserId.toString() === userId &&
    documentIds.includes(chunkDocumentId.toString())
  );
}

let vectorSearchIndexCheck: Promise<boolean> | undefined;

export async function ensureAtlasVectorSearchIndex(): Promise<boolean> {
  if (!env.MONGODB_URI.startsWith('mongodb+srv://')) return false;
  if (vectorSearchIndexCheck) return vectorSearchIndexCheck;

  vectorSearchIndexCheck = (async () => {
    try {
      const database = mongoose.connection.db;
      if (!database) return false;
      const collection = database.collection(DocumentChunk.collection.collectionName);
      const existing = await collection.listSearchIndexes().toArray();
      if (existing.some((index) => index.name === VECTOR_SEARCH_INDEX)) {
        console.info('Atlas Vector Search index is available', {
          index: VECTOR_SEARCH_INDEX,
        });
        return true;
      }

      await collection.createSearchIndex({
        name: VECTOR_SEARCH_INDEX,
        type: 'vectorSearch',
        definition: {
          fields: [
            {
              type: 'vector',
              path: 'embedding',
              numDimensions: EMBEDDING_DIMENSIONS,
              similarity: 'cosine',
            },
            { type: 'filter', path: 'userId' },
            { type: 'filter', path: 'documentId' },
          ],
        },
      });
      console.info('Atlas Vector Search index creation requested', {
        index: VECTOR_SEARCH_INDEX,
      });
      return true;
    } catch (error) {
      vectorSearchIndexCheck = undefined;
      const message = error instanceof Error ? error.message : 'Unknown Atlas index error';
      console.warn('Atlas Vector Search index unavailable; using scoped database retrieval', {
        message: message
          .replace(/mongodb(?:\+srv)?:\/\/[^@\s]+@[^\s]+/gi, '[redacted-mongodb-uri]')
          .replace(/AIza[A-Za-z0-9_-]{20,}/g, '[redacted]')
          .slice(0, 300),
      });
      return false;
    }
  })();
  return vectorSearchIndexCheck;
}

export async function waitForAtlasChunkVisibility(input: {
  userId: Types.ObjectId;
  documentId: Types.ObjectId;
  queryVector: number[];
  expectedChunkCount: number;
  shouldContinue: () => Promise<boolean>;
}): Promise<boolean> {
  if (!env.MONGODB_URI.startsWith('mongodb+srv://')) return true;
  if (input.queryVector.length !== EMBEDDING_DIMENSIONS) {
    throw new ApiError(502, 'The stored embedding dimensions do not match the Atlas Vector Search index.');
  }

  const database = mongoose.connection.db;
  if (!database) {
    throw new ApiError(503, 'MongoDB is not connected while waiting for vector indexing.');
  }
  const collection = database.collection(DocumentChunk.collection.collectionName);
  const startedAt = performance.now();
  const limit = Math.min(input.expectedChunkCount, 10_000);
  const numCandidates = Math.min(Math.max(limit * 20, 100), 10_000);
  let visibilityQueryWarningLogged = false;

  console.info('Upload step: waiting for Atlas Vector Search visibility', {
    documentId: input.documentId.toString(),
    expectedChunkCount: input.expectedChunkCount,
    index: VECTOR_SEARCH_INDEX,
  });

  while (performance.now() - startedAt < ATLAS_VISIBILITY_TIMEOUT_MS) {
    if (!(await input.shouldContinue())) return false;
    try {
      const [result] = await collection
        .aggregate<{ visibleCount: number }>([
          {
            $vectorSearch: {
              index: VECTOR_SEARCH_INDEX,
              path: 'embedding',
              queryVector: input.queryVector,
              numCandidates,
              limit,
              filter: {
                $and: [
                  { userId: input.userId },
                  { documentId: input.documentId },
                ],
              },
            },
          },
          { $count: 'visibleCount' },
        ])
        .toArray();
      const visibleCount = result?.visibleCount ?? 0;
      if (visibleCount >= input.expectedChunkCount) {
        console.info('Upload step: Atlas Vector Search can find document chunks', {
          documentId: input.documentId.toString(),
          visibleChunkCount: visibleCount,
          durationMs: Math.round(performance.now() - startedAt),
        });
        return true;
      }
    } catch (error) {
      if (!visibilityQueryWarningLogged) {
        visibilityQueryWarningLogged = true;
        console.warn('Atlas Vector Search visibility query is not ready yet', {
          documentId: input.documentId.toString(),
          errorName: error instanceof Error ? error.name : typeof error,
        });
      }
    }
    await new Promise((resolve) => setTimeout(resolve, ATLAS_VISIBILITY_POLL_MS));
  }

  throw new ApiError(
    503,
    'Atlas Vector Search did not index all document chunks in time. Please retry the upload.',
  );
}

export interface RankedChunk {
  _id: Types.ObjectId;
  documentId: Types.ObjectId;
  documentTitle: string;
  chunkIndex: number;
  pageNumber: number;
  text: string;
  score: number;
}

async function retrieveAtlasChunks(input: {
  userId: Types.ObjectId;
  documentIds: Types.ObjectId[];
  queryEmbedding: number[];
  topK: number;
}): Promise<RankedChunk[]> {
  const database = mongoose.connection.db;
  if (!database) return [];

  return database
    .collection(DocumentChunk.collection.collectionName)
    .aggregate<RankedChunk>([
      {
        $vectorSearch: {
          index: VECTOR_SEARCH_INDEX,
          path: 'embedding',
          queryVector: input.queryEmbedding,
          numCandidates: Math.max(input.topK * 20, 100),
          limit: input.topK,
          filter: {
            $and: [
              { userId: input.userId },
              { documentId: { $in: input.documentIds } },
            ],
          },
        },
      },
      {
        $project: {
          _id: 1,
          documentId: 1,
          documentTitle: 1,
          chunkIndex: 1,
          pageNumber: 1,
          text: 1,
          score: { $meta: 'vectorSearchScore' },
        },
      },
    ])
    .toArray();
}

async function retrieveLocallyRankedChunks(input: {
  userId: Types.ObjectId;
  documentIds: Types.ObjectId[];
  queryEmbedding: number[];
  topK: number;
}): Promise<RankedChunk[]> {
  const chunks = await DocumentChunk.find({
    userId: input.userId,
    documentId: { $in: input.documentIds },
  })
    .select('userId documentId documentTitle chunkIndex pageNumber text embedding')
    .lean();

  const documentIds = input.documentIds.map((id) => id.toString());
  return chunks
    .filter((chunk) =>
      isChunkAccessibleToUser(
        chunk.userId,
        chunk.documentId,
        input.userId.toString(),
        documentIds,
      ),
    )
    .map((chunk) => ({
      _id: chunk._id,
      documentId: chunk.documentId,
      documentTitle: chunk.documentTitle,
      chunkIndex: chunk.chunkIndex,
      pageNumber: chunk.pageNumber,
      text: chunk.text,
      score: cosineSimilarity(input.queryEmbedding, chunk.embedding),
    }))
    .sort((left, right) => right.score - left.score)
    .slice(0, input.topK);
}

export async function retrieveRelevantChunks(input: {
  userId: string;
  documentIds: string[];
  query: string;
  topK?: number;
}, options: {
  embedQuery?: (query: string) => Promise<number[]>;
  forceLocal?: boolean;
} = {}) {
  if (!Types.ObjectId.isValid(input.userId)) {
    throw new ApiError(401, 'Invalid authenticated user.');
  }
  if (
    input.documentIds.length === 0 ||
    input.documentIds.length > 5 ||
    input.documentIds.some((id) => !Types.ObjectId.isValid(id))
  ) {
    throw new ApiError(400, 'One or more document IDs are invalid.');
  }

  const documentObjectIds = [...new Set(input.documentIds)].map(
    (id) => new Types.ObjectId(id),
  );

  const queryEmbeddingStartedAt = performance.now();
  const queryEmbedding = options.embedQuery
    ? await options.embedQuery(input.query)
    : (await embedContents([input.query], 'RETRIEVAL_QUERY'))[0];
  console.info('Retrieval step: query embedding created', {
    durationMs: Math.round(performance.now() - queryEmbeddingStartedAt),
  });
  if (!queryEmbedding?.length) {
    throw new ApiError(502, 'The embedding provider returned an empty query embedding.');
  }

  const topK = Math.max(1, input.topK ?? 5);
  const userObjectId = new Types.ObjectId(input.userId);
  const retrievalStartedAt = performance.now();
  let ranked: RankedChunk[];
  const retrievePerDocument = async (
    retrieve: (query: {
      userId: Types.ObjectId;
      documentIds: Types.ObjectId[];
      queryEmbedding: number[];
      topK: number;
    }) => Promise<RankedChunk[]>,
  ) =>
    (
      await Promise.all(
        documentObjectIds.map((documentId) =>
          retrieve({
            userId: userObjectId,
            documentIds: [documentId],
            queryEmbedding,
            topK,
          }),
        ),
      )
    ).flat();

  if (!options.forceLocal && env.MONGODB_URI.startsWith('mongodb+srv://')) {
    try {
      ranked = await retrievePerDocument(retrieveAtlasChunks);
      console.info('Retrieval step: Atlas Vector Search complete', {
        returnedCount: ranked.length,
        durationMs: Math.round(performance.now() - retrievalStartedAt),
      });
      if (documentObjectIds.some((id) => !ranked.some((chunk) => chunk.documentId.equals(id)))) {
        console.warn('Atlas Vector Search missed a selected document; using scoped database retrieval', {
          index: VECTOR_SEARCH_INDEX,
          queryDimensions: queryEmbedding.length,
          documentCount: documentObjectIds.length,
        });
        ranked = await retrievePerDocument(retrieveLocallyRankedChunks);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown vector search error';
      console.warn('Atlas Vector Search query failed; using scoped database retrieval', {
        message: message
          .replace(/mongodb(?:\+srv)?:\/\/[^@\s]+@[^\s]+/gi, '[redacted-mongodb-uri]')
          .replace(/AIza[A-Za-z0-9_-]{20,}/g, '[redacted]')
          .slice(0, 300),
      });
      ranked = await retrievePerDocument(retrieveLocallyRankedChunks);
    }
  } else {
    ranked = await retrievePerDocument(retrieveLocallyRankedChunks);
  }

  ranked = balanceRankedChunks(ranked, documentObjectIds, topK);
  console.info('Retrieval step: candidates ranked', {
    returnedCount: ranked.length,
    durationMs: Math.round(performance.now() - retrievalStartedAt),
  });
  return ranked
    .filter((chunk) =>
      isChunkAccessibleToUser(
        userObjectId,
        chunk.documentId,
        input.userId,
        input.documentIds,
      ),
    )
    .map((chunk) => ({
      id: chunk._id.toString(),
      documentId: chunk.documentId.toString(),
      documentTitle: chunk.documentTitle,
      chunkIndex: chunk.chunkIndex,
      pageNumber: chunk.pageNumber,
      text: chunk.text,
      score: chunk.score,
    }));
}

function balanceRankedChunks(
  chunks: RankedChunk[],
  documentIds: Types.ObjectId[],
  topK: number,
): RankedChunk[] {
  const byDocument = new Map<string, RankedChunk[]>();
  const seenChunkIds = new Set<string>();
  for (const chunk of chunks) {
    const chunkId = chunk._id.toString();
    if (seenChunkIds.has(chunkId)) continue;
    seenChunkIds.add(chunkId);
    const documentId = chunk.documentId.toString();
    const documentChunks = byDocument.get(documentId) ?? [];
    documentChunks.push(chunk)
    byDocument.set(documentId, documentChunks)
  }
  for (const documentChunks of byDocument.values()) {
    documentChunks.sort((left, right) => right.score - left.score)
  }

  const selected: RankedChunk[] = []
  const selectedIds = new Set<string>()
  const quota = Math.max(1, Math.floor(topK / documentIds.length))
  for (const documentId of documentIds) {
    const candidates = byDocument.get(documentId.toString()) ?? []
    for (const candidate of candidates.slice(0, quota)) {
      selected.push(candidate)
      selectedIds.add(candidate._id.toString())
    }
  }

  const remaining = [...byDocument.values()]
    .flat()
    .filter((chunk) => !selectedIds.has(chunk._id.toString()))
    .sort((left, right) => right.score - left.score)
  for (const candidate of remaining) {
    if (selected.length >= topK) break
    selected.push(candidate)
  }
  return selected
    .sort((left, right) => right.score - left.score)
    .slice(0, topK)
}

export async function retrieveAllDocumentChunks(input: {
  userId: string;
  documentIds: string[];
}) {
  if (!Types.ObjectId.isValid(input.userId)) {
    throw new ApiError(401, 'Invalid authenticated user.');
  }
  if (
    input.documentIds.length === 0 ||
    input.documentIds.length > 5 ||
    input.documentIds.some((id) => !Types.ObjectId.isValid(id))
  ) {
    throw new ApiError(400, 'One or more document IDs are invalid.');
  }

  const startedAt = performance.now();
  const userId = new Types.ObjectId(input.userId);
  const documentIds = input.documentIds.map((id) => new Types.ObjectId(id));
  const chunks = await DocumentChunk.find({
    userId,
    documentId: { $in: documentIds },
  })
    .select('userId documentId documentTitle chunkIndex pageNumber text')
    .sort({ documentId: 1, pageNumber: 1, chunkIndex: 1 })
    .lean();

  const selectedIds = documentIds.map((id) => id.toString());
  const accessibleChunks = chunks.filter((chunk) =>
    isChunkAccessibleToUser(
      chunk.userId,
      chunk.documentId,
      input.userId,
      selectedIds,
    ),
  );
  console.info('Retrieval step: all document chunks loaded', {
    chunkCount: accessibleChunks.length,
    documentCount: documentIds.length,
    durationMs: Math.round(performance.now() - startedAt),
  });

  return accessibleChunks.map((chunk) => ({
    id: chunk._id.toString(),
    documentId: chunk.documentId.toString(),
    documentTitle: chunk.documentTitle,
    chunkIndex: chunk.chunkIndex,
    pageNumber: chunk.pageNumber,
    text: chunk.text,
  }));
}
