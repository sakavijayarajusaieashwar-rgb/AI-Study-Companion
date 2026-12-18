import { model, Schema, Types } from 'mongoose';

export interface ExtractedPage {
  pageNumber: number;
  text: string;
}

export interface StudyDocumentRecord {
  userId: Types.ObjectId;
  title: string;
  filename: string;
  contentType: string;
  size: number;
  pageCount: number;
  gridFsId: Types.ObjectId;
  extractedText: string;
  extractedPages: ExtractedPage[];
  textTruncated: boolean;
  processingStatus: 'processing' | 'ready' | 'failed';
  processingStartedAt?: Date;
  processingError?: string;
  createdAt: Date;
}

const studyDocumentSchema = new Schema<StudyDocumentRecord>(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    title: { type: String, required: true, trim: true, maxlength: 100 },
    filename: { type: String, required: true, maxlength: 255 },
    contentType: { type: String, required: true },
    size: { type: Number, required: true },
    pageCount: { type: Number, required: true, min: 1 },
    gridFsId: { type: Schema.Types.ObjectId, required: true, unique: true },
    extractedText: { type: String, required: true, maxlength: 500_000 },
    extractedPages: [
      {
        pageNumber: { type: Number, required: true, min: 1 },
        text: { type: String, required: true, maxlength: 500_000 },
      },
    ],
    textTruncated: { type: Boolean, required: true, default: false },
    processingStatus: {
      type: String,
      enum: ['processing', 'ready', 'failed'],
      required: true,
      default: 'ready',
      index: true,
    },
    processingStartedAt: { type: Date },
    processingError: { type: String, maxlength: 300 },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

studyDocumentSchema.index({ userId: 1, createdAt: -1 });

export const StudyDocument = model<StudyDocumentRecord>(
  'StudyDocument',
  studyDocumentSchema,
);
