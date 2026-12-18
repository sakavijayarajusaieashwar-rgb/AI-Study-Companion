import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import morgan from 'morgan';
import mongoose from 'mongoose';
import { env } from './config/env.js';
import authRouter from './routes/auth.routes.js';
import documentRouter from './routes/document.routes.js';
import studyRouter from './routes/study.routes.js';
import { errorHandler } from './middleware/errorHandler.js';

export const app = express();

const frontendUrl = new URL(env.FRONTEND_ORIGIN);
const allowedFrontendOrigins = [frontendUrl.origin];
if (frontendUrl.hostname === 'localhost' || frontendUrl.hostname === '127.0.0.1') {
  frontendUrl.hostname =
    frontendUrl.hostname === 'localhost' ? '127.0.0.1' : 'localhost';
  allowedFrontendOrigins.push(frontendUrl.origin);
}

app.use(helmet());
app.use(cors({ origin: allowedFrontendOrigins }));
app.use(express.json({ limit: '100kb' }));
app.use(morgan('dev'));

app.get('/api/health', (_request, response) => {
  const ready = mongoose.connection.readyState === 1 && Boolean(mongoose.connection.db);
  response.status(ready ? 200 : 503).json({
    status: ready ? 'ok' : 'unavailable',
    database: ready ? 'connected' : 'disconnected',
  });
});
app.use('/api/auth', authRouter);
app.use('/api/documents', documentRouter);
app.use('/api/study', studyRouter);
app.use((_request, response) => {
  response.status(404).json({ message: 'Route not found' });
});
app.use(errorHandler);
