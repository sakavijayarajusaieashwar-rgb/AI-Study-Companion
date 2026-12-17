import { model, Schema, Types } from 'mongoose';

export interface QuizAttemptAnswer {
  question: string;
  options?: string[];
  topic: string;
  selectedIndex: number;
  correctIndex: number;
  isCorrect: boolean;
  documentId?: Types.ObjectId;
  supportingChunkId?: Types.ObjectId;
  pageNumber?: number;
}

export interface QuizAttemptRecord {
  userId: Types.ObjectId;
  documentIds: Types.ObjectId[];
  score: number;
  questionCount: number;
  answers: QuizAttemptAnswer[];
  createdAt: Date;
}

const quizAttemptSchema = new Schema<QuizAttemptRecord>(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    documentIds: [{ type: Schema.Types.ObjectId, ref: 'StudyDocument', required: true }],
    score: { type: Number, required: true, min: 0 },
    questionCount: { type: Number, required: true, min: 1 },
    answers: [
      {
        question: { type: String, required: true, maxlength: 500 },
        options: [{ type: String, maxlength: 200 }],
        topic: { type: String, required: true, maxlength: 100 },
        selectedIndex: { type: Number, required: true, min: 0, max: 3 },
        correctIndex: { type: Number, required: true, min: 0, max: 3 },
        isCorrect: { type: Boolean, required: true },
        documentId: { type: Schema.Types.ObjectId, ref: 'StudyDocument' },
        supportingChunkId: { type: Schema.Types.ObjectId, ref: 'DocumentChunk' },
        pageNumber: { type: Number, min: 1 },
      },
    ],
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

quizAttemptSchema.index({ userId: 1, createdAt: -1 });

export const QuizAttempt = model<QuizAttemptRecord>('QuizAttempt', quizAttemptSchema);
