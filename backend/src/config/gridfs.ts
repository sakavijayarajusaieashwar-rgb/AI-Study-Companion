import mongoose from 'mongoose';

export function getGridFSBucket(): mongoose.mongo.GridFSBucket {
  const database = mongoose.connection.db;
  if (!database) {
    throw new Error('MongoDB is not connected');
  }

  return new mongoose.mongo.GridFSBucket(database, { bucketName: 'studyFiles' });
}
