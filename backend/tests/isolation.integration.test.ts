import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { finished } from 'node:stream/promises';
import { Readable } from 'node:stream';
import test from 'node:test';

const testMongoUri = process.env.MONGODB_TEST_URI;

test(
  "authenticated users cannot read, query, or delete another user's study data",
  { skip: !testMongoUri },
  async () => {
    if (!testMongoUri) return;
    const databaseName = new URL(testMongoUri).pathname.split('/')[1] ?? '';
    if (!databaseName.toLowerCase().includes('test')) {
      throw new Error('MONGODB_TEST_URI must point to a database with "test" in its name.');
    }

    process.env.MONGODB_URI = testMongoUri;
    process.env.JWT_SECRET ??= 'isolation-integration-test-secret-at-least-32-characters';
    process.env.FRONTEND_ORIGIN ??= 'http://localhost:5173';

    const mongoose = (await import('mongoose')).default;
    const { app } = await import('../src/app.js');
    const { signup } = await import('../src/services/auth.service.js');
    const { migrateWeakTopicsToDocumentScope } = await import(
      '../src/services/weakTopic.service.js'
    );
    const { StudyDocument } = await import('../src/models/StudyDocument.js');
    const { DocumentChunk } = await import('../src/models/DocumentChunk.js');
    const { QuizAttempt } = await import('../src/models/QuizAttempt.js');
    const { StudyPlan } = await import('../src/models/StudyPlan.js');
    const { WeakTopic } = await import('../src/models/WeakTopic.js');
    const { Types } = await import('mongoose');

    const userIds: string[] = [];
    const gridFsIds: string[] = [];
    let server: ReturnType<typeof app.listen> | undefined;

    try {
      await mongoose.connect(testMongoUri);
      await migrateWeakTopicsToDocumentScope();
      const owner = await signup(
        'Test Owner',
        `owner-${randomUUID()}@example.test`,
        'owner-password-123',
      );
      const otherUser = await signup(
        'Test User',
        `other-${randomUUID()}@example.test`,
        'other-password-123',
      );
      userIds.push(owner.user.id, otherUser.user.id);

      const ownerId = new Types.ObjectId(owner.user.id);
      const otherUserId = new Types.ObjectId(otherUser.user.id);
      const ownerGridFsId = new Types.ObjectId();
      gridFsIds.push(ownerGridFsId.toString());
      const ownerSmallGridFsId = new Types.ObjectId();
      const ownerExcludedGridFsId = new Types.ObjectId();
      const ownerProcessingGridFsId = new Types.ObjectId();
      const ownerFailedGridFsId = new Types.ObjectId();
      const otherGridFsId = new Types.ObjectId();
      gridFsIds.push(otherGridFsId.toString());
      const otherOrphanGridFsId = new Types.ObjectId();
      gridFsIds.push(otherOrphanGridFsId.toString());
      const database = mongoose.connection.db;
      assert.ok(database);
      const bucket = new mongoose.mongo.GridFSBucket(database, { bucketName: 'studyFiles' });
      const fileUpload = bucket.openUploadStreamWithId(ownerGridFsId, 'shared-notes.pdf', {
        contentType: 'application/pdf',
        metadata: { userId: ownerId.toString() },
      });
      const fileUploadFinished = finished(fileUpload);
      Readable.from(Buffer.from('test PDF bytes')).pipe(fileUpload);
      await fileUploadFinished;
      const otherFileUpload = bucket.openUploadStreamWithId(otherGridFsId, 'shared-notes.pdf', {
        contentType: 'application/pdf',
        metadata: { userId: otherUserId.toString() },
      });
      const otherFileUploadFinished = finished(otherFileUpload);
      Readable.from(Buffer.from('other test PDF bytes')).pipe(otherFileUpload);
      await otherFileUploadFinished;
      const otherOrphanUpload = bucket.openUploadStreamWithId(otherOrphanGridFsId, 'orphan.pdf', {
        contentType: 'application/pdf',
        metadata: { userId: otherUserId.toString() },
      });
      const otherOrphanUploadFinished = finished(otherOrphanUpload);
      Readable.from(Buffer.from('orphan PDF bytes')).pipe(otherOrphanUpload);
      await otherOrphanUploadFinished;

      const ownerDocument = await StudyDocument.create({
        userId: ownerId,
        title: 'Private owner notes',
        filename: 'shared-notes.pdf',
        contentType: 'application/pdf',
        size: 12,
        gridFsId: ownerGridFsId,
        extractedText: 'Private material',
        extractedPages: [{ pageNumber: 1, text: 'Private material' }],
        textTruncated: false,
        processingStatus: 'ready',
      });
      const otherDocument = await StudyDocument.create({
        userId: otherUserId,
        title: 'Other user notes',
        filename: 'shared-notes.pdf',
        contentType: 'application/pdf',
        size: 12,
        gridFsId: otherGridFsId,
        extractedText: 'Other material',
        extractedPages: [{ pageNumber: 1, text: 'Other material' }],
        textTruncated: false,
        processingStatus: 'ready',
      });
      const ownerSmallDocument = await StudyDocument.create({
        userId: ownerId,
        title: 'Small second notes',
        filename: 'shared-notes.pdf',
        contentType: 'application/pdf',
        size: 12,
        gridFsId: ownerSmallGridFsId,
        extractedText: 'Small second document material',
        extractedPages: [{ pageNumber: 1, text: 'Small second document material' }],
        textTruncated: false,
        processingStatus: 'ready',
      });
      const ownerExcludedDocument = await StudyDocument.create({
        userId: ownerId,
        title: 'Unselected notes',
        filename: 'shared-notes.pdf',
        contentType: 'application/pdf',
        size: 12,
        gridFsId: ownerExcludedGridFsId,
        extractedText: 'Unselected document material',
        extractedPages: [{ pageNumber: 1, text: 'Unselected document material' }],
        textTruncated: false,
        processingStatus: 'ready',
      });
      const ownerProcessingDocument = await StudyDocument.create({
        userId: ownerId,
        title: 'Processing notes',
        filename: 'processing.pdf',
        contentType: 'application/pdf',
        size: 12,
        gridFsId: ownerProcessingGridFsId,
        extractedText: 'Processing material',
        extractedPages: [{ pageNumber: 1, text: 'Processing material' }],
        textTruncated: false,
        processingStatus: 'processing',
      });
      const ownerFailedDocument = await StudyDocument.create({
        userId: ownerId,
        title: 'Failed notes',
        filename: 'failed.pdf',
        contentType: 'application/pdf',
        size: 12,
        gridFsId: ownerFailedGridFsId,
        extractedText: '',
        extractedPages: [],
        textTruncated: false,
        processingStatus: 'failed',
        processingError: 'The file could not be processed.',
      });
      const ownerChunk = await DocumentChunk.create({
        userId: ownerId,
        documentId: ownerDocument._id,
        documentTitle: ownerDocument.title,
        chunkIndex: 0,
        pageNumber: 1,
        text: 'Private material',
        embedding: [1, 0],
      });
      await DocumentChunk.insertMany(
        Array.from({ length: 8 }, (_, index) => ({
          userId: ownerId,
          documentId: ownerDocument._id,
          documentTitle: ownerDocument.title,
          chunkIndex: index + 1,
          pageNumber: 1,
          text: `Large document chunk ${index + 1}`,
          embedding: [1, 0],
        })),
      );
      const ownerSmallChunk = await DocumentChunk.create({
        userId: ownerId,
        documentId: ownerSmallDocument._id,
        documentTitle: ownerSmallDocument.title,
        chunkIndex: 0,
        pageNumber: 3,
        text: 'Small second document material',
        embedding: [0.8, 0.6],
      });
      const ownerExcludedChunk = await DocumentChunk.create({
        userId: ownerId,
        documentId: ownerExcludedDocument._id,
        documentTitle: ownerExcludedDocument.title,
        chunkIndex: 0,
        pageNumber: 1,
        text: 'Unselected document material',
        embedding: [1, 0],
      });
      const otherChunk = await DocumentChunk.create({
        userId: otherUserId,
        documentId: otherDocument._id,
        documentTitle: otherDocument.title,
        chunkIndex: 0,
        pageNumber: 1,
        text: 'Other material',
        embedding: [1, 0],
      });
      await QuizAttempt.create({
        userId: ownerId,
        documentIds: [ownerDocument._id],
        score: 0,
        questionCount: 1,
        answers: [{
          question: 'Private quiz question',
          options: ['A', 'B', 'C', 'D'],
          topic: 'Private quiz topic',
          selectedIndex: 0,
          correctIndex: 1,
          isCorrect: false,
          documentId: ownerDocument._id,
          supportingChunkId: ownerChunk._id,
          pageNumber: 1,
        }],
      });
      await WeakTopic.create({
        userId: ownerId,
        documentId: ownerDocument._id,
        topic: 'Private quiz topic',
        attempts: 1,
        correct: 0,
        incorrect: 1,
        accuracy: 0,
      });
      await StudyPlan.create({
        userId: ownerId,
        title: 'Private revision plan',
        documentIds: [ownerDocument._id],
        minutesPerDay: 30,
        schedule: [{ day: 1, focusMinutes: 30, focus: 'Private topic', activities: ['Private activity'] }],
      });
      const mixedPlan = await StudyPlan.create({
        userId: ownerId,
        title: 'Mixed revision plan',
        documentIds: [ownerDocument._id, ownerSmallDocument._id],
        minutesPerDay: 30,
        schedule: [
          { day: 1, focusMinutes: 30, focus: 'Private quiz topic — Private owner notes', activities: ['Review Private owner notes'] },
          { day: 2, focusMinutes: 30, focus: 'Library Information — Small second notes', activities: ['Review Small second notes'] },
        ],
      });

      const { retrieveRelevantChunks } = await import('../src/services/chunk.service.js');
      const balancedChunks = await retrieveRelevantChunks(
        {
          userId: owner.user.id,
          documentIds: [ownerDocument._id.toString(), ownerSmallDocument._id.toString()],
          query: 'shared notes',
          topK: 5,
        },
        { embedQuery: async () => [1, 0], forceLocal: true },
      );
      assert.ok(balancedChunks.some((chunk) => chunk.documentId === ownerDocument._id.toString()));
      assert.ok(balancedChunks.some((chunk) => chunk.documentId === ownerSmallDocument._id.toString()));
      assert.equal(
        balancedChunks.some((chunk) => chunk.documentId === ownerExcludedDocument._id.toString()),
        false,
      );
      assert.ok(balancedChunks.length <= 5);

      const ownerWithForeignDocument = await retrieveRelevantChunks(
        {
          userId: owner.user.id,
          documentIds: [ownerDocument._id.toString(), otherDocument._id.toString()],
          query: 'shared filename',
          topK: 5,
        },
        { embedQuery: async () => [1, 0], forceLocal: true },
      );
      assert.ok(ownerWithForeignDocument.every((chunk) => chunk.documentId !== otherDocument._id.toString()));
      assert.ok(ownerWithForeignDocument.every((chunk) => chunk.id !== otherChunk._id.toString()));

      const { saveQuizAttempt } = await import('../src/services/study.service.js');
      await saveQuizAttempt(owner.user.id, {
        documentIds: [ownerDocument._id.toString(), ownerSmallDocument._id.toString()],
        answers: [
          {
            question: 'Which fact is in the first document?',
            options: ['First', 'Second', 'Third', 'Fourth'],
            topic: ' Library   Information ',
            selectedIndex: 0,
            correctIndex: 1,
            supportingChunkId: ownerChunk._id.toString(),
            pageNumber: 1,
          },
          {
            question: 'Which fact is in the second document?',
            options: ['First', 'Second', 'Third', 'Fourth'],
            topic: 'library information',
            selectedIndex: 0,
            correctIndex: 1,
            supportingChunkId: ownerSmallChunk._id.toString(),
            pageNumber: 3,
          },
        ],
      });
      const fifteenQuestionAttempt = await saveQuizAttempt(owner.user.id, {
        documentIds: [ownerDocument._id.toString(), ownerSmallDocument._id.toString()],
        answers: Array.from({ length: 15 }, (_, index) => {
          const source = index % 2 === 0 ? ownerChunk : ownerSmallChunk;
          return {
            question: `Fifteen-question quiz item ${index + 1}`,
            options: ['First', 'Second', 'Third', 'Fourth'],
            topic: 'Fifteen-question topic',
            selectedIndex: 0,
            correctIndex: 1,
            supportingChunkId: source._id.toString(),
            pageNumber: source.pageNumber,
          };
        }),
      });
      assert.equal(fifteenQuestionAttempt.questionCount, 15);
      const sameNamedTopics = await WeakTopic.find({
        userId: ownerId,
        topic: { $in: ['Library Information', 'library information'] },
      }).lean();
      assert.equal(sameNamedTopics.length, 2);
      assert.deepEqual(
        new Set(sameNamedTopics.map((topic) => topic.documentId.toString())),
        new Set([ownerDocument._id.toString(), ownerSmallDocument._id.toString()]),
      );

      server = app.listen(0);
      await new Promise<void>((resolve) => server?.once('listening', resolve));
      const address = server.address();
      assert.ok(address && typeof address === 'object');
      const baseUrl = `http://127.0.0.1:${address.port}/api`;
      const request = (path: string, token: string, init?: RequestInit) =>
        fetch(`${baseUrl}${path}`, {
          ...init,
          headers: {
            Authorization: `Bearer ${token}`,
            ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
            ...init?.headers,
          },
        });

      const listedDocuments = await request('/documents', otherUser.token);
      assert.equal(listedDocuments.status, 200);
      assert.deepEqual(
        (await listedDocuments.json() as { documents: Array<{ id: string }> }).documents.map(({ id }) => id),
        [otherDocument._id.toString()],
      );

      const chat = await request('/study/chat', otherUser.token, {
        method: 'POST',
        body: JSON.stringify({ documentIds: [ownerDocument._id.toString()], question: 'Read this', history: [] }),
      });
      assert.equal(chat.status, 400);
      assert.match(
        (await chat.json() as { message: string }).message,
        /invalid, deleted, or unavailable/,
      );

      const quiz = await request('/study/quiz', otherUser.token, {
        method: 'POST',
        body: JSON.stringify({ documentIds: [ownerDocument._id.toString()], questionCount: 5 }),
      });
      assert.equal(quiz.status, 400);

      const tooManyDocuments = await request('/study/chat', owner.token, {
        method: 'POST',
        body: JSON.stringify({
          documentIds: Array.from({ length: 6 }, () => new Types.ObjectId().toString()),
          question: 'Read these notes',
          history: [],
        }),
      });
      assert.equal(tooManyDocuments.status, 400);
      assert.match((await tooManyDocuments.json() as { message: string }).message, /no more than five/);

      for (const [document, message] of [
        [ownerProcessingDocument, /still processing/],
        [ownerFailedDocument, /failed processing/],
      ] as const) {
        const unavailableChat = await request('/study/chat', owner.token, {
          method: 'POST',
          body: JSON.stringify({
            documentIds: [document._id.toString()],
            question: 'Read this document',
            history: [],
          }),
        });
        assert.equal(unavailableChat.status, 400);
        assert.match((await unavailableChat.json() as { message: string }).message, message);
      }

      const topics = await request('/study/weak-topics', otherUser.token);
      assert.equal(topics.status, 200);
      assert.deepEqual((await topics.json() as { topics: unknown[] }).topics, []);
      const filteredTopics = await request(
        `/study/weak-topics?documentIds=${ownerDocument._id.toString()}`,
        otherUser.token,
      );
      assert.equal(filteredTopics.status, 400);

      const plans = await request('/study/plans', otherUser.token);
      assert.equal(plans.status, 200);
      assert.deepEqual((await plans.json() as { plans: unknown[] }).plans, []);
      const plan = await request('/study/plans', otherUser.token, {
        method: 'POST',
        body: JSON.stringify({
          documentIds: [ownerDocument._id.toString()],
          days: 7,
          minutesPerDay: 30,
        }),
      });
      assert.equal(plan.status, 400);

      const profile = await request('/auth/profile', otherUser.token, {
        method: 'PATCH',
        body: JSON.stringify({ name: 'Updated Other User' }),
      });
      assert.equal(profile.status, 200);
      assert.equal((await profile.json() as { user: { name: string } }).user.name, 'Updated Other User');
      const ownerProfile = await request('/auth/me', owner.token);
      assert.equal(ownerProfile.status, 200);
      assert.equal((await ownerProfile.json() as { user: { name: string } }).user.name, 'Test Owner');

      const preferences = await request('/auth/preferences', otherUser.token, {
        method: 'PATCH',
        body: JSON.stringify({
          appearanceTheme: 'dark',
          studyPreferences: {
            defaultQuizQuestionCount: 15,
            defaultRevisionDays: 12,
            defaultRevisionMinutes: 45,
          },
        }),
      });
      assert.equal(preferences.status, 200);
      assert.deepEqual(
        (await preferences.json() as {
          user: {
            appearanceTheme: string;
            studyPreferences: { defaultQuizQuestionCount: number; defaultRevisionDays: number; defaultRevisionMinutes: number };
          };
        }).user,
        {
          id: otherUser.user.id,
          name: 'Updated Other User',
          email: otherUser.user.email,
          createdAt: otherUser.user.createdAt,
          appearanceTheme: 'dark',
          studyPreferences: {
            defaultQuizQuestionCount: 15,
            defaultRevisionDays: 12,
            defaultRevisionMinutes: 45,
          },
        },
      );

      const stats = await request('/auth/stats', otherUser.token);
      assert.equal(stats.status, 200);
      assert.deepEqual(await stats.json(), { stats: { documents: 1, quizzes: 0, plans: 0 } });

      const exported = await request('/auth/export', otherUser.token);
      assert.equal(exported.status, 200);
      const exportedData = await exported.json() as {
        documents: Array<{ title: string }>;
        quizAttempts: unknown[];
        weakTopics: unknown[];
        studyPlans: unknown[];
      };
      assert.deepEqual(exportedData.documents.map(({ title }) => title), ['Other user notes']);
      assert.deepEqual(exportedData.quizAttempts, []);
      assert.deepEqual(exportedData.weakTopics, []);
      assert.deepEqual(exportedData.studyPlans, []);

      const invalidPasswordChange = await request('/auth/password', otherUser.token, {
        method: 'PATCH',
        body: JSON.stringify({
          currentPassword: 'wrong-current-password',
          newPassword: 'new-password-123',
          confirmPassword: 'new-password-123',
        }),
      });
      assert.equal(invalidPasswordChange.status, 400);
      const invalidAccountDeletion = await request('/auth/account', otherUser.token, {
        method: 'DELETE',
        body: JSON.stringify({ confirmation: owner.user.email }),
      });
      assert.equal(invalidAccountDeletion.status, 400);
      assert.ok(await (await import('../src/models/User.js')).User.exists({ _id: otherUserId }));

      await QuizAttempt.create({
        userId: otherUserId,
        documentIds: [otherDocument._id],
        score: 0,
        questionCount: 1,
        answers: [{
          question: 'Other quiz question',
          options: ['A', 'B', 'C', 'D'],
          topic: 'Other quiz topic',
          selectedIndex: 0,
          correctIndex: 1,
          isCorrect: false,
          documentId: otherDocument._id,
          supportingChunkId: otherChunk._id,
          pageNumber: 1,
        }],
      });
      await WeakTopic.create({
        userId: otherUserId,
        documentId: otherDocument._id,
        topic: 'Other quiz topic',
        attempts: 1,
        correct: 0,
        incorrect: 1,
        accuracy: 0,
      });
      await StudyPlan.create({
        userId: otherUserId,
        title: 'Other revision plan',
        documentIds: [otherDocument._id],
        minutesPerDay: 30,
        schedule: [{ day: 1, focusMinutes: 30, focus: 'Other topic', activities: ['Other activity'] }],
      });

      const deletion = await request(`/documents/${ownerDocument._id.toString()}`, otherUser.token, {
        method: 'DELETE',
      });
      assert.equal(deletion.status, 403);
      assert.ok(await StudyDocument.exists({ _id: ownerDocument._id, userId: ownerId }));
      assert.ok(await DocumentChunk.exists({ _id: ownerChunk._id, userId: ownerId }));

      const otherAccountDeletion = await request('/auth/account', otherUser.token, {
        method: 'DELETE',
        body: JSON.stringify({ confirmation: otherUser.user.email }),
      });
      assert.equal(otherAccountDeletion.status, 204);
      assert.equal(await (await request('/auth/me', otherUser.token)).status, 401);
      assert.equal(await StudyDocument.exists({ _id: otherDocument._id }), null);
      assert.equal(await DocumentChunk.exists({ userId: otherUserId }), null);
      assert.equal(await QuizAttempt.exists({ userId: otherUserId }), null);
      assert.equal(await WeakTopic.exists({ userId: otherUserId }), null);
      assert.equal(await StudyPlan.exists({ userId: otherUserId }), null);
      assert.equal(await (await import('../src/models/User.js')).User.exists({ _id: otherUserId }), null);
      assert.ok(await StudyDocument.exists({ _id: ownerDocument._id, userId: ownerId }));
      assert.ok(await DocumentChunk.exists({ _id: ownerChunk._id, userId: ownerId }));
      assert.equal(
        await database.collection('studyFiles.files').findOne({ _id: otherGridFsId }),
        null,
      );
      assert.equal(
        await database.collection('studyFiles.files').findOne({ _id: otherOrphanGridFsId }),
        null,
      );

      const ownerDeletion = await request(
        `/documents/${ownerDocument._id.toString()}`,
        owner.token,
        { method: 'DELETE' },
      );
      assert.equal(ownerDeletion.status, 204);
      assert.equal(await StudyDocument.exists({ _id: ownerDocument._id }), null);
      assert.equal(await DocumentChunk.exists({ _id: ownerChunk._id }), null);
      assert.ok(await StudyDocument.exists({ _id: ownerSmallDocument._id, userId: ownerId }));
      assert.ok(await StudyDocument.exists({ _id: ownerExcludedDocument._id, userId: ownerId }));
      assert.equal(
        await DocumentChunk.exists({ documentId: ownerDocument._id, userId: ownerId }),
        null,
      );
      assert.ok(
        await DocumentChunk.exists({ documentId: ownerSmallDocument._id, userId: ownerId }),
      );
      const remainingAttempts = await QuizAttempt.find({ userId: ownerId }).lean();
      assert.equal(remainingAttempts.length, 2);
      assert.ok(remainingAttempts.every((attempt) =>
        attempt.answers.every(
          (answer) => answer.documentId?.toString() === ownerSmallDocument._id.toString(),
        ) &&
        attempt.documentIds.every((id) => id.toString() === ownerSmallDocument._id.toString()),
      ));
      assert.equal(
        await WeakTopic.exists({
          userId: ownerId,
          documentId: ownerDocument._id,
          topic: 'Library Information',
        }),
        null,
      );
      assert.ok(
        await WeakTopic.exists({
          userId: ownerId,
          documentId: ownerSmallDocument._id,
          topic: 'library information',
        }),
      );
      assert.equal(await StudyPlan.exists({ _id: mixedPlan._id }), true);
      const retainedPlan = await StudyPlan.findById(mixedPlan._id).lean();
      assert.deepEqual(
        retainedPlan?.documentIds.map((id) => id.toString()),
        [ownerSmallDocument._id.toString()],
      );
      assert.equal(await StudyPlan.exists({ userId: ownerId, title: 'Private revision plan' }), null);
      const deletedChat = await request('/study/chat', owner.token, {
        method: 'POST',
        body: JSON.stringify({
          documentIds: [ownerDocument._id.toString()],
          question: 'What did this file say?',
          history: [],
        }),
      });
      assert.equal(deletedChat.status, 400);
      assert.equal(
        await database.collection('studyFiles.files').findOne({ _id: ownerGridFsId }),
        null,
      );
    } finally {
      if (server) {
        await new Promise<void>((resolve, reject) =>
          server?.close((error) => (error ? reject(error) : resolve())),
        );
      }
      if (userIds.length) {
        const ids = userIds.map((id) => new Types.ObjectId(id));
        await Promise.all([
          DocumentChunk.deleteMany({ userId: { $in: ids } }),
          QuizAttempt.deleteMany({ userId: { $in: ids } }),
          StudyPlan.deleteMany({ userId: { $in: ids } }),
          StudyDocument.deleteMany({ userId: { $in: ids } }),
          WeakTopic.deleteMany({ userId: { $in: ids } }),
          (await import('../src/models/User.js')).User.deleteMany({ _id: { $in: ids } }),
        ]);
      }
      if (gridFsIds.length && mongoose.connection.db) {
        await Promise.all(gridFsIds.flatMap((id) => {
          const fileId = new Types.ObjectId(id);
          return [
            mongoose.connection.db!.collection('studyFiles.files').deleteOne({ _id: fileId }),
            mongoose.connection.db!.collection('studyFiles.chunks').deleteMany({ files_id: fileId }),
          ];
        }));
      }
      await mongoose.disconnect();
    }
  },
);
