import { model, Schema, Types } from 'mongoose';

export interface StudyPlanDay {
  day: number;
  focusMinutes?: number;
  focus: string;
  activities: string[];
}

export interface StudyPlanRecord {
  userId: Types.ObjectId;
  title: string;
  documentIds: Types.ObjectId[];
  minutesPerDay: number;
  schedule: StudyPlanDay[];
  createdAt: Date;
}

const studyPlanSchema = new Schema<StudyPlanRecord>(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    title: { type: String, required: true, maxlength: 120 },
    documentIds: [{ type: Schema.Types.ObjectId, ref: 'StudyDocument', required: true }],
    minutesPerDay: { type: Number, required: true, min: 15, max: 180 },
    schedule: [
      {
        day: { type: Number, required: true },
        focusMinutes: { type: Number, min: 1, max: 180 },
        focus: { type: String, required: true, maxlength: 200 },
        activities: [{ type: String, required: true, maxlength: 500 }],
      },
    ],
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

studyPlanSchema.index({ userId: 1, createdAt: -1 });

export const StudyPlan = model<StudyPlanRecord>('StudyPlan', studyPlanSchema);
