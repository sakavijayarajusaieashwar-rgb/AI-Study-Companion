import { model, Schema, Types } from 'mongoose';

export interface DocumentChunkRecord {
  userId: Types.ObjectId;
  documentId: Types.ObjectId;
  documentTitle: string;
  chunkIndex: number;
  pageNumber: number;
  text: string;
  embedding: number[];
  createdAt: Date;
}

const documentChunkSchema = new Schema<DocumentChunkRecord>(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    documentId: { type: Schema.Types.ObjectId, ref: 'StudyDocument', required: true, index: true },
    documentTitle: { type: String, required: true, maxlength: 100 },
    chunkIndex: { type: Number, required: true, min: 0 },
    pageNumber: { type: Number, required: true, min: 1 },
    text: { type: String, required: true, maxlength: 2_000 },
    embedding: { type: [Number], required: true },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

documentChunkSchema.index({ userId: 1, documentId: 1, chunkIndex: 1 });
documentChunkSchema.index({ userId: 1, documentId: 1 });

export const DocumentChunk = model<DocumentChunkRecord>(
  'DocumentChunk',
  documentChunkSchema,
);
