import assert from 'node:assert/strict';
import test from 'node:test';

process.env.MONGODB_URI ??= 'mongodb://127.0.0.1:27017/test';
process.env.JWT_SECRET ??=
  'phase-seven-test-secret-at-least-32-characters';
process.env.FRONTEND_ORIGIN ??= 'http://localhost:5173';

function createTextPdf(pageCount: number, includeText = true): Buffer {
  const objects = new Map<number, string>();
  const pageObjectIds = Array.from({ length: pageCount }, (_, index) => 4 + index * 2);
  objects.set(1, '<< /Type /Catalog /Pages 2 0 R >>');
  objects.set(
    2,
    `<< /Type /Pages /Kids [${pageObjectIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageCount} >>`,
  );
  objects.set(3, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');

  pageObjectIds.forEach((pageObjectId, index) => {
    const pageNumber = index + 1;
    const contentObjectId = pageObjectId + 1;
    const content = includeText
      ? `BT /F1 18 Tf 50 700 Td (Page ${pageNumber} distinct study notes) Tj ET`
      : '';
    objects.set(
      pageObjectId,
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] ` +
        `/Resources << /Font << /F1 3 0 R >> >> /Contents ${contentObjectId} 0 R >>`,
    );
    objects.set(
      contentObjectId,
      `<< /Length ${Buffer.byteLength(content, 'ascii')} >>\nstream\n${content}\nendstream`,
    );
  });

  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  for (let id = 1; id <= 3 + pageCount * 2; id += 1) {
    offsets.push(Buffer.byteLength(pdf, 'ascii'));
    pdf += `${id} 0 obj\n${objects.get(id)}\nendobj\n`;
  }
  const xrefOffset = Buffer.byteLength(pdf, 'ascii');
  pdf += `xref\n0 ${offsets.length}\n0000000000 65535 f \n`;
  pdf += offsets
    .slice(1)
    .map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`)
    .join('');
  pdf += `trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(pdf, 'ascii');
}

test('PDF upload metadata rejects empty, oversized, and invalid signature files', async () => {
  const { validatePdfUploadMetadata } = await import(
    '../src/services/document.service.js'
  );
  const { ApiError } = await import('../src/utils/ApiError.js');

  assert.throws(
    () =>
      validatePdfUploadMetadata({
        buffer: Buffer.alloc(0),
        originalname: 'empty.pdf',
        size: 0,
      }),
    (error: unknown) =>
      error instanceof ApiError &&
      error.statusCode === 400 &&
      error.message.includes('empty'),
  );

  assert.throws(
    () =>
      validatePdfUploadMetadata({
        buffer: Buffer.alloc(10 * 1024 * 1024 + 1),
        originalname: 'large.pdf',
        size: 10 * 1024 * 1024 + 1,
      }),
    (error: unknown) =>
      error instanceof ApiError &&
      error.statusCode === 413,
  );

  assert.throws(
    () =>
      validatePdfUploadMetadata({
        buffer: Buffer.from('not-a-pdf'),
        originalname: 'fake.pdf',
        size: 9,
      }),
    (error: unknown) =>
      error instanceof ApiError &&
      error.statusCode === 400 &&
      error.message.includes('valid PDF'),
  );
});

test('PDF extraction gives clear errors for malformed and scanned-only files', async () => {
  const { extractPdfPages } = await import('../src/services/document.service.js');
  const { ApiError } = await import('../src/utils/ApiError.js');

  await assert.rejects(
    () => extractPdfPages(Buffer.from('%PDF-1.4\nmalformed')),
    (error: unknown) =>
      error instanceof ApiError &&
      error.statusCode === 422 &&
      error.message.includes('malformed'),
  );
  await assert.rejects(
    () => extractPdfPages(createTextPdf(1, false)),
    (error: unknown) =>
      error instanceof ApiError &&
      error.statusCode === 422 &&
      error.message.includes('scanned images'),
  );
});

test('chunking creates overlap and preserves page numbers', async () => {
  const { chunkPages } = await import('../src/services/chunk.service.js');
  const text = 'A'.repeat(1_250);

  const chunks = chunkPages([{ pageNumber: 7, text }]);

  assert.equal(chunks.length, 2);
  assert.equal(chunks[0]?.pageNumber, 7);
  assert.equal(chunks[1]?.pageNumber, 7);
  assert.equal(chunks[0]?.text.length, 1_200);
  assert.equal(chunks[1]?.text.length, 200);
});

test('retrieval isolation helper rejects another user and document', async () => {
  const { isChunkAccessibleToUser } = await import(
    '../src/services/chunk.service.js'
  );

  assert.equal(
    isChunkAccessibleToUser(
      '507f1f77bcf86cd799439011',
      '507f1f77bcf86cd799439012',
      '507f1f77bcf86cd799439011',
      ['507f1f77bcf86cd799439012'],
    ),
    true,
  );
  assert.equal(
    isChunkAccessibleToUser(
      '507f1f77bcf86cd799439099',
      '507f1f77bcf86cd799439012',
      '507f1f77bcf86cd799439011',
      ['507f1f77bcf86cd799439012'],
    ),
    false,
  );
  assert.equal(
    isChunkAccessibleToUser(
      '507f1f77bcf86cd799439011',
      '507f1f77bcf86cd799439099',
      '507f1f77bcf86cd799439011',
      ['507f1f77bcf86cd799439012'],
    ),
    false,
  );
});

test('citation labels map only to retrieved chunks and preserve numbered answer citations', async () => {
  const {
    mapNumberedCitationSections,
    mapSourceLabelsToCitations,
    parseCitationLabels,
  } = await import('../src/services/study.service.js');
  const { ApiError } = await import('../src/utils/ApiError.js');
  const chunks = [
    {
      id: 'chunk-a',
      documentId: 'document-a',
      documentTitle: 'Biology',
      pageNumber: 2,
    },
    {
      id: 'chunk-b',
      documentId: 'document-b',
      documentTitle: 'Chemistry',
      pageNumber: 9,
    },
  ];

  assert.deepEqual(mapSourceLabelsToCitations(['S2', 'S1', 'S2'], chunks), [
    {
      documentTitle: 'Chemistry',
      pageNumber: 9,
      chunkId: 'chunk-b',
      documentId: 'document-b',
    },
    {
      documentTitle: 'Biology',
      pageNumber: 2,
      chunkId: 'chunk-a',
      documentId: 'document-a',
    },
  ]);
  assert.deepEqual(
    parseCitationLabels(
      'One [[CITE:S1]] two [[CITE:S1, S2]] three [[CITE:S1], [CITE:S2]] four [CITE:S2]',
    ),
    {
      markers: ['S1', 'S1, S2', 'S1', 'S2', 'S2'],
      labels: ['S1', 'S1', 'S2', 'S1', 'S2', 'S2'],
    },
  );
  assert.deepEqual(
    mapNumberedCitationSections(
      '1. Explain biology\n2. Explain chemistry',
      '1. Biology answer [[CITE:S1]]\n2. Chemistry answer [CITE:S2]',
      chunks,
    ),
    [
      {
        questionNumber: 1,
        citations: [
          {
            documentTitle: 'Biology',
            pageNumber: 2,
            chunkId: 'chunk-a',
            documentId: 'document-a',
          },
        ],
      },
      {
        questionNumber: 2,
        citations: [
          {
            documentTitle: 'Chemistry',
            pageNumber: 9,
            chunkId: 'chunk-b',
            documentId: 'document-b',
          },
        ],
      },
    ],
  );
  assert.throws(
    () => mapSourceLabelsToCitations(['S3'], chunks),
    (error: unknown) =>
      error instanceof ApiError &&
      error.statusCode === 502 &&
      error.message.includes('retry'),
  );
  assert.throws(
    () => mapSourceLabelsToCitations([], chunks),
    (error: unknown) =>
      error instanceof ApiError &&
      error.statusCode === 502 &&
      error.message.includes('retry'),
  );
});

test('chat answers recognize NOT_FOUND, reject empty output, and normalize citation punctuation', async () => {
  const {
    classifyChatAnswer,
    groupChunksByPage,
    isDocumentSummaryRequest,
    validateChatAnswer,
  } = await import('../src/services/study.service.js');
  const { ApiError } = await import('../src/utils/ApiError.js');
  const chunks = [
    {
      id: 'chunk-a',
      documentId: 'document-a',
      documentTitle: 'Biology',
      pageNumber: 2,
    },
    {
      id: 'chunk-b',
      documentId: 'document-a',
      documentTitle: 'Biology',
      pageNumber: 3,
    },
  ];

  assert.deepEqual(classifyChatAnswer(' [[NOT_FOUND]] '), {
    kind: 'not_found',
    answer: "This isn't in your notes.",
  });
  assert.deepEqual(
    validateChatAnswer(
      '[[NOT_FOUND]]This isn\'t in your notes.\n\n**General explanation (not from your notes):** Start by identifying the known values.',
      chunks,
      [],
    ),
    {
      answer:
        "This isn't in your notes.\n\n**General explanation (not from your notes):** Start by identifying the known values.",
      citations: [],
      notFound: true,
    },
  );
  const mixedAnswer = validateChatAnswer(
    '1. Ohm’s law is described in the notes [[CITE:S1]].\n' +
      '2. Who won the 2011 World Cup? [[NOT_FOUND]] This is not in your notes.',
    chunks,
    ['S1'],
  );
  assert.deepEqual(mixedAnswer.citations.map((citation) => citation.pageNumber), [2]);
  assert.equal(mixedAnswer.notFound, false);
  assert.doesNotMatch(mixedAnswer.answer, /CITE:|NOT_FOUND/);
  assert.deepEqual(
    validateChatAnswer('The notes state this rule [[CITE:S1]].', chunks, ['S1']),
    {
      answer: 'The notes state this rule.',
      citations: [
        {
          documentTitle: 'Biology',
          pageNumber: 2,
          chunkId: 'chunk-a',
          documentId: 'document-a',
        },
      ],
      notFound: false,
    },
  );
  const wrappedMarkers = validateChatAnswer(
    'These claims are supported [[CITE:S1], [CITE:S2]].',
    chunks,
    ['S1', 'S2'],
  );
  assert.equal(wrappedMarkers.answer, 'These claims are supported.');
  assert.equal(wrappedMarkers.citations.length, 2);
  assert.doesNotMatch(wrappedMarkers.answer, /CITE:/);
  assert.deepEqual(
    classifyChatAnswer('The result is \\(\\frac{1}{2}\\) [[CITE:S1]] .'),
    {
      kind: 'answer',
      answer: 'The result is 1/2.',
    },
  );
  assert.deepEqual(classifyChatAnswer('The result is $$x^2$$ [[CITE:S1]].'), {
    kind: 'answer',
    answer: 'The result is x².',
  });
  assert.deepEqual(
    classifyChatAnswer('The symbols are \\Omega, \\rho, \\propto, and 10^{-19}.'),
    {
      kind: 'answer',
      answer: 'The symbols are Ω, ρ, ∝, and 10⁻¹⁹.',
    },
  );
  assert.deepEqual(classifyChatAnswer('Hi there! The notes explain this [[CITE:S1]].'), {
    kind: 'answer',
    answer: 'The notes explain this.',
  });
  assert.throws(
    () => classifyChatAnswer('[[NOT_FOUND]][[CITE:S1]]'),
    (error: unknown) =>
      error instanceof ApiError &&
      error.statusCode === 502 &&
      error.message.includes('empty answer'),
  );
  assert.throws(
    () => classifyChatAnswer(''),
    (error: unknown) =>
      error instanceof ApiError &&
      error.statusCode === 502 &&
      error.message.includes('empty answer'),
  );
  assert.throws(
    () => classifyChatAnswer('[[CITE:S1]]'),
    (error: unknown) =>
      error instanceof ApiError &&
      error.statusCode === 502 &&
      error.message.includes('empty answer'),
  );
  assert.throws(
    () => validateChatAnswer('The notes state this rule [[CITE:S1]].', chunks, ['S2']),
    (error: unknown) =>
      error instanceof ApiError &&
      error.statusCode === 502 &&
      error.message.includes('verify'),
  );
  assert.throws(
    () => validateChatAnswer('The notes state this rule without a citation.', chunks, []),
    (error: unknown) =>
      error instanceof ApiError &&
      error.statusCode === 502 &&
      error.message.includes('source citation'),
  );
  assert.throws(
    () =>
      validateChatAnswer(
        '[[NOT_FOUND]]This unsupported detail [[CITE:S1]].',
        chunks,
        ['S1'],
      ),
    (error: unknown) =>
      error instanceof ApiError &&
      error.statusCode === 502 &&
      error.message.includes('invalid answer'),
  );
  assert.equal(isDocumentSummaryRequest('Summarize the key ideas'), true);
  assert.equal(isDocumentSummaryRequest('Explain this one concept'), false);
  const secondPage = {
    id: 'chunk-page-3',
    documentId: 'document-a',
    documentTitle: 'Biology',
    pageNumber: 3,
  };
  assert.throws(
    () =>
      validateChatAnswer(
        'The notes cover this [[CITE:S1]].',
        [...chunks, secondPage],
        undefined,
        true,
      ),
    (error: unknown) =>
      error instanceof ApiError &&
      error.statusCode === 502 &&
      error.message.includes('every page'),
  );
  assert.deepEqual(
    groupChunksByPage([
      {
        id: 'chunk-page-1-late',
        documentId: 'document-a',
        documentTitle: 'Biology',
        chunkIndex: 1,
        pageNumber: 1,
        text: 'page one end',
      },
      {
        id: 'chunk-page-2',
        documentId: 'document-a',
        documentTitle: 'Biology',
        chunkIndex: 2,
        pageNumber: 2,
        text: 'page two',
      },
      {
        id: 'chunk-page-1-first',
        documentId: 'document-a',
        documentTitle: 'Biology',
        chunkIndex: 0,
        pageNumber: 1,
        text: 'page one start',
      },
    ]),
    [
      {
        id: 'chunk-page-1-first',
        documentId: 'document-a',
        documentTitle: 'Biology',
        pageNumber: 1,
        text: 'page one start\npage one end',
      },
      {
        id: 'chunk-page-2',
        documentId: 'document-a',
        documentTitle: 'Biology',
        pageNumber: 2,
        text: 'page two',
      },
    ],
  );
});

test('whole-document summary sources cover every page of a 24-page PDF', async () => {
  const { extractPdfPages } = await import('../src/services/document.service.js');
  const { groupChunksByPage, validateChatAnswer } = await import(
    '../src/services/study.service.js'
  );

  const pages = await extractPdfPages(createTextPdf(24));
  assert.equal(pages.length, 24);
  assert.match(pages[0]?.text ?? '', /Page 1 distinct study notes/);
  assert.match(pages[23]?.text ?? '', /Page 24 distinct study notes/);

  const sources = groupChunksByPage(
    pages.map((page, index) => ({
      id: `page-chunk-${page.pageNumber}`,
      documentId: 'long-document',
      documentTitle: 'Long study notes',
      chunkIndex: index,
      ...page,
    })),
  );
  const answer = sources
    .map((_, index) => `Page ${index + 1} covered [[CITE:S${index + 1}]]`)
    .join('\n');
  const validated = validateChatAnswer(answer, sources, undefined, true);

  assert.deepEqual(
    validated.citations.map((citation) => citation.pageNumber),
    Array.from({ length: 24 }, (_, index) => index + 1),
  );
});

test('social chat messages receive friendly citation-free replies', async () => {
  const { getSocialReply } = await import('../src/services/study.service.js');

  assert.match(getSocialReply('Hey!') ?? '', /Hi!/);
  assert.match(getSocialReply('Hi, how are you?') ?? '', /Hi!/);
  assert.match(getSocialReply('Thank you so much.') ?? '', /welcome/i);
  assert.match(getSocialReply('Thanks for explaining that!') ?? '', /welcome/i);
  assert.equal(getSocialReply('Thanks, can you explain this simply?'), undefined);
  assert.equal(getSocialReply('Thanks, I have a question about college fees.'), undefined);
  assert.equal(getSocialReply('Hey, explain this simply.'), undefined);
});

test('quiz topics trim and collapse whitespace and compare case-insensitively', async () => {
  const { normalizeTopicKey, normalizeTopicName } = await import(
    '../src/services/study.service.js'
  );

  assert.equal(
    normalizeTopicName('  Library   General   Information  '),
    'Library General Information',
  );
  assert.equal(
    normalizeTopicKey(' Library  General Information '),
    normalizeTopicKey('library general information'),
  );
});

test('quiz filtering rejects meta wording and requires one verified correct option', async () => {
  const { hasSingleCorrectQuizOption, isQuizQuestionWordingValid } = await import(
    '../src/services/study.service.js'
  );
  const cleanQuestion = {
    question: 'Which rule describes the relationship between voltage and current?',
    options: ['Ohm’s law', 'Newton’s law', 'Boyle’s law', 'Hooke’s law'],
    explanation: 'The notes describe voltage as proportional to current.',
  };

  assert.equal(isQuizQuestionWordingValid(cleanQuestion), true);
  assert.equal(
    isQuizQuestionWordingValid({
      ...cleanQuestion,
      explanation: 'The text does not state the relationship.',
    }),
    false,
  );
  assert.equal(hasSingleCorrectQuizOption([1], 1), true);
  assert.equal(hasSingleCorrectQuizOption([1, 2], 1), false);
  assert.equal(hasSingleCorrectQuizOption([1, 1], 1), false);
  assert.equal(hasSingleCorrectQuizOption([], 1), false);
});

test('quiz fallback source selection is spread across a long document', async () => {
  const { spreadChunksAcrossDocument } = await import(
    '../src/services/study.service.js'
  );
  const chunks = Array.from({ length: 24 }, (_, index) => ({
    id: `chunk-${index + 1}`,
    documentId: 'document-a',
    documentTitle: 'Long notes',
    chunkIndex: index,
    pageNumber: index + 1,
    text: `Page ${index + 1} notes`,
  }));

  assert.deepEqual(
    spreadChunksAcrossDocument(chunks, 6).map((chunk) => chunk.pageNumber),
    [1, 5, 10, 14, 19, 24],
  );
});

test('quiz generation balances mocked questions and binds document/page evidence', async () => {
  const { allocateQuizQuestions, generateQuiz } = await import(
    '../src/services/study.service.js'
  );
  const documentIds = ['document-a', 'document-b'];
  const chunks = [
    {
      id: 'chunk-a',
      documentId: documentIds[0]!,
      documentTitle: 'First notes',
      chunkIndex: 0,
      pageNumber: 2,
      text: 'A supported fact from the first notes.',
    },
    {
      id: 'chunk-b',
      documentId: documentIds[1]!,
      documentTitle: 'Second notes',
      chunkIndex: 0,
      pageNumber: 8,
      text: 'A supported fact from the second notes.',
    },
  ];
  assert.deepEqual([...allocateQuizQuestions(10, documentIds).values()], [5, 5]);

  let questionsForReview: Array<{
    questionIndex: number;
    answerIndex: number;
  }> = [];
  let serial = 0;
  const generateText = async (prompt: string) => {
    if (prompt.startsWith('Create exactly ')) {
      const count = Number(prompt.match(/^Create exactly (\d+)/)?.[1]);
      const allocationText = prompt.match(/remaining allocation: (\[[^\n]+\])/i)?.[1];
      assert.ok(allocationText);
      const allocation = JSON.parse(allocationText) as Array<{
        documentId: string;
        questions: number;
      }>;
      const candidates = allocation.flatMap(({ documentId, questions }) => {
        const source = chunks.find((chunk) => chunk.documentId === documentId);
        assert.ok(source);
        return Array.from({ length: questions }, () => {
          serial += 1;
          return {
            question: `Question ${serial} about ${documentId}`,
            options: ['Supported answer', 'Other one', 'Other two', 'Other three'],
            answerIndex: 0,
            explanation: `The notes support question ${serial}.`,
            topic: 'Notes',
            documentId,
            supportingChunkId: source.id,
            pageNumber: source.pageNumber,
          };
        });
      });
      assert.equal(candidates.length, count);
      questionsForReview = candidates.map((candidate, questionIndex) => ({
        questionIndex,
        answerIndex: candidate.answerIndex,
      }));
      return JSON.stringify({ questions: candidates });
    }

    const candidatesStart = prompt.indexOf('Candidates:\n');
    assert.notEqual(candidatesStart, -1);
    const candidates = JSON.parse(
      prompt.slice(candidatesStart + 'Candidates:\n'.length),
    ) as Array<{ questionIndex: number; answerIndex: number }>;
    assert.deepEqual(candidates.map(({ questionIndex, answerIndex }) => ({
      questionIndex,
      answerIndex,
    })), questionsForReview);
    return JSON.stringify({
      questions: questionsForReview.map(({ questionIndex, answerIndex }) => ({
        questionIndex,
        trueOptionIndices: [answerIndex],
        answerSupportedByChunk: true,
      })),
    });
  };

  const result = await generateQuiz(
    'test-user',
    { documentIds, questionCount: 10 },
    {
      initialChunks: chunks,
      existingTopicNames: [],
      fallbackChunks: [],
      generateText,
    },
  );
  assert.equal(result.questions.length, 10);
  assert.deepEqual(
    result.questions.reduce<Record<string, number>>((totals, question) => {
      totals[question.documentId] = (totals[question.documentId] ?? 0) + 1;
      return totals;
    }, {}),
    { 'document-a': 5, 'document-b': 5 },
  );
  assert.ok(result.questions.every((question) => {
    const chunk = chunks.find((source) => source.id === question.supportingChunkId);
    return (
      chunk?.documentId === question.documentId &&
      chunk.pageNumber === question.pageNumber &&
      question.explanation.includes(`Page ${question.pageNumber}`)
    );
  }));
});

test('revision allocation gives weaker topics more days and strong topics short reviews', async () => {
  const { allocateRevisionTopics } = await import(
    '../src/services/study.service.js'
  );
  const weakTopics = [
    { topic: 'Circuits', documentTitle: 'Physics notes', accuracy: 0.3, incorrect: 7 },
    { topic: 'Waves', documentTitle: 'Physics notes', accuracy: 0.7, incorrect: 3 },
  ];
  const strongTopics = [
    { topic: 'Units', documentTitle: 'Physics notes', accuracy: 0.95, incorrect: 1 },
  ];
  const assignments = allocateRevisionTopics(weakTopics, strongTopics, 10, 30);
  const circuitsDays = assignments.filter((item) => item.topic.topic === 'Circuits').length;
  const wavesDays = assignments.filter((item) => item.topic.topic === 'Waves').length;

  assert.ok(circuitsDays > wavesDays);
  assert.ok(assignments.some((item) => item.strongReviewTopic?.topic === 'Units'));
  assert.ok(
    assignments
      .filter((item) => item.strongReviewTopic)
      .every((item) => item.focusMinutes >= 25),
  );
  assert.equal(assignments.length, 10);
});

test('document ownership helper rejects cross-user deletion', async () => {
  const { isDocumentOwnedByUser } = await import(
    '../src/services/document.service.js'
  );

  assert.equal(
    isDocumentOwnedByUser('507f1f77bcf86cd799439011', '507f1f77bcf86cd799439011'),
    true,
  );
  assert.equal(
    isDocumentOwnedByUser('507f1f77bcf86cd799439011', '507f1f77bcf86cd799439099'),
    false,
  );
});

test('authentication middleware rejects missing and invalid bearer tokens', async () => {
  const { requireAuth } = await import('../src/middleware/requireAuth.js');

  const invalidRequest = {
    header: (name: string) =>
      name.toLowerCase() === 'authorization' ? 'Bearer malformed-token' : undefined,
  } as Parameters<typeof requireAuth>[0];
  const missingRequest = { header: () => undefined } as Parameters<typeof requireAuth>[0];
  for (const request of [invalidRequest, missingRequest]) {
    const statusCode = await new Promise<number>((resolve) => {
      requireAuth(request, {} as never, (error?: unknown) => {
        assert.equal(typeof error, 'object');
        resolve((error as { statusCode: number }).statusCode);
      });
    });
    assert.equal(statusCode, 401);
  }
});

test('health route reports MongoDB readiness', async () => {
  const { app } = await import('../src/app.js');
  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');

  const response = await fetch(`http://127.0.0.1:${address.port}/api/health`);
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), {
    status: 'unavailable',
    database: 'disconnected',
  });
  const allowedOrigin = await fetch(`http://127.0.0.1:${address.port}/api/health`, {
    headers: { Origin: 'http://localhost:5173' },
  });
  assert.equal(allowedOrigin.headers.get('access-control-allow-origin'), 'http://localhost:5173');
  const rejectedOrigin = await fetch(`http://127.0.0.1:${address.port}/api/health`, {
    headers: { Origin: 'https://untrusted.example' },
  });
  assert.equal(rejectedOrigin.headers.get('access-control-allow-origin'), 'http://localhost:5173');
  const invalidJson = await fetch(`http://127.0.0.1:${address.port}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{',
  });
  assert.equal(invalidJson.status, 400);
  assert.deepEqual(await invalidJson.json(), { message: 'Invalid JSON request body.' });

  const oversizedJson = await fetch(`http://127.0.0.1:${address.port}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ payload: 'x'.repeat(101 * 1024) }),
  });
  assert.equal(oversizedJson.status, 413);
  assert.deepEqual(await oversizedJson.json(), { message: 'Request body is too large.' });
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
});
