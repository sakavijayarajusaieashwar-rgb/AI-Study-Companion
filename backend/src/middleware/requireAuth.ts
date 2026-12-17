import type { RequestHandler } from 'express';
import jwt from 'jsonwebtoken';
import { Types } from 'mongoose';
import { env } from '../config/env.js';
import { User } from '../models/User.js';
import { ApiError } from '../utils/ApiError.js';

export const requireAuth: RequestHandler = (request, _response, next) => {
  const authorization = request.header('authorization');
  const [scheme, token] = authorization?.split(' ') ?? [];

  if (scheme !== 'Bearer' || !token) {
    next(new ApiError(401, 'Authentication required'));
    return;
  }

  try {
    const payload = jwt.verify(token, env.JWT_SECRET);
    if (typeof payload === 'string' || typeof payload.sub !== 'string') {
      throw new ApiError(401, 'Invalid authentication token');
    }

    if (!Types.ObjectId.isValid(payload.sub)) {
      throw new ApiError(401, 'Invalid authentication token');
    }

    void User.exists({ _id: payload.sub, accountStatus: { $ne: 'deleting' } })
      .then((userExists) => {
        if (!userExists) {
          next(new ApiError(401, 'User account no longer exists'));
          return;
        }
        request.authUserId = payload.sub;
        next();
      })
      .catch(next);
  } catch (error) {
    if (error instanceof ApiError) {
      next(error);
      return;
    }
    next(new ApiError(401, 'Invalid or expired authentication token'));
  }
};
