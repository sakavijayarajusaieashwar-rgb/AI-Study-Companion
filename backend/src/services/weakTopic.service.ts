import type { ClientSession, Types } from 'mongoose';
import { QuizAttempt } from '../models/QuizAttempt.js';
import { WeakTopic } from '../models/WeakTopic.js';

function normalizeTopic(topic: string): string {
  return topic.trim().replace(/\s+/g, ' ');
}

export async function rebuildWeakTopicsForUser(
  userId: Types.ObjectId,
  session?: ClientSession,
): Promise<void> {
  const attemptsQuery = QuizAttempt.find({ userId })
    .select('documentIds answers')
    .lean();
  if (session) attemptsQuery.session(session);
  const attempts = await attemptsQuery;
  const topics = new Map<
    string,
    { documentId: Types.ObjectId; topic: string; attempts: number; correct: number }
  >();

  for (const attempt of attempts) {
    for (const answer of attempt.answers) {
      const topic = normalizeTopic(answer.topic);
      if (!topic) continue;
      const documentIds = answer.documentId
        ? [answer.documentId]
        : attempt.documentIds;
      for (const documentId of documentIds) {
        const key = `${documentId.toString()}:${topic.toLowerCase()}`;
        const total = topics.get(key) ?? {
          documentId,
          topic,
          attempts: 0,
          correct: 0,
        };
        total.attempts += 1;
        if (answer.isCorrect) total.correct += 1;
        topics.set(key, total);
      }
    }
  }

  const options = session ? { session } : undefined;
  await WeakTopic.deleteMany({ userId }, options);
  if (topics.size) {
    await WeakTopic.insertMany(
      [...topics.values()].map(({ documentId, topic, attempts: count, correct }) => ({
        userId,
        documentId,
        topic,
        attempts: count,
        correct,
        incorrect: count - correct,
        accuracy: correct / count,
      })),
      session ? { session } : {},
    );
  }
}

export async function migrateWeakTopicsToDocumentScope(): Promise<void> {
  await WeakTopic.init();
  const indexes = await WeakTopic.collection.indexes();
  const legacyUniqueIndex = indexes.find(
    (index) =>
      index.unique &&
      Object.keys(index.key).length === 2 &&
      index.key.userId === 1 &&
      index.key.topic === 1,
  );
  const hasLegacyTopics = Boolean(
    await WeakTopic.exists({ documentId: { $exists: false } }),
  );
  if (legacyUniqueIndex?.name) {
    await WeakTopic.collection.dropIndex(legacyUniqueIndex.name);
  }
  await WeakTopic.collection.createIndex(
    { userId: 1, documentId: 1, topic: 1 },
    { unique: true },
  );
  if (!legacyUniqueIndex && !hasLegacyTopics) return;

  const userIds = new Map<string, Types.ObjectId>();
  for (const userId of await QuizAttempt.distinct('userId')) {
    userIds.set(userId.toString(), userId);
  }
  for (const userId of await WeakTopic.distinct('userId')) {
    userIds.set(userId.toString(), userId);
  }
  for (const userId of userIds.values()) {
    await rebuildWeakTopicsForUser(userId);
  }
}
