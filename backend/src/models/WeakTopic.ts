import { model, Schema, Types } from 'mongoose';

export interface WeakTopicRecord {
  userId: Types.ObjectId;
  documentId: Types.ObjectId;
  topic: string;
  attempts: number;
  correct: number;
  incorrect: number;
  accuracy: number;
  updatedAt: Date;
}

const weakTopicSchema = new Schema<WeakTopicRecord>(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    documentId: { type: Schema.Types.ObjectId, ref: 'StudyDocument', required: true },
    topic: { type: String, required: true, trim: true, maxlength: 100 },
    attempts: { type: Number, required: true, min: 0 },
    correct: { type: Number, required: true, min: 0 },
    incorrect: { type: Number, required: true, min: 0 },
    accuracy: { type: Number, required: true, min: 0, max: 1 },
  },
  { timestamps: { createdAt: false, updatedAt: true } },
);

weakTopicSchema.index({ userId: 1, documentId: 1, topic: 1 }, { unique: true });
weakTopicSchema.index({ userId: 1, accuracy: 1, incorrect: -1 });

export const WeakTopic = model<WeakTopicRecord>('WeakTopic', weakTopicSchema);
