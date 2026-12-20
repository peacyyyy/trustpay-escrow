import { Router } from 'express';
import { getProjectAuditLog } from './project.audit.controller.js';
import { getProjects, createProject, getProjectById, updateProject } from './project.controller.js';
import { createProjectFileUploadUrl } from './project.files.controller.js';
import { createReview, getProjectReviews } from '../reviews/review.controller.js';
import { cacheMiddleware, invalidateCache } from '../../shared/middleware/cache.js';
import { authenticate, optionalAuthenticate } from '../../shared/middleware/auth.js';

const router = Router();

router.get('/:id/audit-log', optionalAuthenticate, getProjectAuditLog);

// Cache projects listing for 60 seconds (public-only; auth-aware inside handler/cache)
router.get('/', optionalAuthenticate, cacheMiddleware(60), getProjects);

// Cache single project details for 60 seconds (private projects are access-checked)
router.get('/:id', optionalAuthenticate, cacheMiddleware(60), getProjectById);

// Invalidate cache when new project is created (Protected by SEP-0010 Authenticate)
router.post(
  '/',
  authenticate,
  async (req, res, next) => {
    await invalidateCache(['cache:/api/projects*']);
    next();
  },
  createProject
);

// Invalidate cache when project status or on-chain metadata is updated (Protected by SEP-0010 Authenticate)
router.patch(
  '/:id',
  authenticate,
  async (req, res, next) => {
    await invalidateCache(['cache:/api/projects*']);
    next();
  },
  updateProject
);

// Presigned file upload URLs with SHA-256 commitment (#368)
router.post('/:id/files/upload-url', authenticate, createProjectFileUploadUrl);

// Mutual reviews on completed escrows (#356)
router.get('/:id/reviews', optionalAuthenticate, getProjectReviews);
router.post('/:id/reviews', authenticate, createReview);

export default router;
