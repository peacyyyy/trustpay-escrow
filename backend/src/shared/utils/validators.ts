import { z } from 'zod';
import { StrKey } from '@stellar/stellar-sdk';

/**
 * 1 unit = 10,000,000 stroops (7-decimal Stellar/Soroban fixed-point precision).
 */
export const STROOPS_PER_UNIT = 10_000_000n;

/**
 * Converts a non-negative decimal number or numeric string into exact 7-decimal stroops.
 * Uses string decimal normalization to avoid IEEE-754 floating-point drift (e.g. 0.1 + 0.2 = 0.3).
 */
export function toStroops(amount: number | string): bigint {
  const num = typeof amount === 'string' ? Number(amount.trim()) : amount;
  if (!Number.isFinite(num) || num < 0) {
    throw new Error(`Invalid monetary amount: ${String(amount)}`);
  }
  const fixed = num.toFixed(7);
  const [wholePart, fracPart = '0000000'] = fixed.split('.');
  return BigInt(wholePart) * STROOPS_PER_UNIT + BigInt(fracPart.padEnd(7, '0').slice(0, 7));
}

/** Sums an array of milestone-like items in exact 7-decimal stroops. */
export function sumStroops(items: ReadonlyArray<{ amount: number | string }>): bigint {
  return items.reduce((acc, item) => acc + toStroops(item.amount), 0n);
}

/** Converts exact stroops back into a JS number with at most 7 decimal places. */
export function fromStroops(stroops: bigint): number {
  const whole = stroops / STROOPS_PER_UNIT;
  const frac = (stroops < 0n ? -stroops : stroops) % STROOPS_PER_UNIT;
  return Number(`${whole}.${frac.toString().padStart(7, '0')}`);
}

/**
 * Validates that the sum of milestone amounts equals the project budget
 * within exact 7-decimal Stellar stroop precision (#366).
 */
export function validateMilestoneBudgetSum(
  budget: number | string,
  milestones: ReadonlyArray<{ amount: number | string }>
): { valid: boolean; error?: string; budgetStroops?: bigint; milestoneSumStroops?: bigint } {
  try {
    const budgetStroops = toStroops(budget);
    const milestoneSumStroops = sumStroops(milestones);
    if (budgetStroops !== milestoneSumStroops) {
      return {
        valid: false,
        budgetStroops,
        milestoneSumStroops,
        error: `Milestone amounts sum (${fromStroops(milestoneSumStroops)}) does not match project budget (${fromStroops(budgetStroops)})`,
      };
    }
    return { valid: true, budgetStroops, milestoneSumStroops };
  } catch (err: any) {
    return { valid: false, error: err?.message || 'Invalid milestone amount or budget' };
  }
}

/**
 * Validates that milestone `depends_on` references are within `[0..N-1]`,
 * contain no self-references, and form a valid acyclic DAG (#366).
 */
export function validateMilestoneDependencies(
  milestones: ReadonlyArray<{ milestone_index?: number; depends_on?: number[] | null }>
): { valid: boolean; error?: string } {
  const n = milestones.length;
  if (n === 0) return { valid: true };

  const adjacency = new Map<number, number[]>();
  const indexSet = new Set<number>();

  for (let i = 0; i < n; i++) {
    const idx = milestones[i].milestone_index ?? i;
    if (!Number.isInteger(idx) || idx < 0) {
      return { valid: false, error: `Invalid milestone_index '${idx}': must be a non-negative integer` };
    }
    if (indexSet.has(idx)) {
      return { valid: false, error: `Duplicate milestone_index '${idx}' in milestone list` };
    }
    indexSet.add(idx);
  }

  for (let i = 0; i < n; i++) {
    const idx = milestones[i].milestone_index ?? i;
    const rawDeps = milestones[i].depends_on;
    if (rawDeps === undefined || rawDeps === null) {
      adjacency.set(idx, []);
      continue;
    }
    if (!Array.isArray(rawDeps)) {
      return { valid: false, error: `Milestone ${idx} depends_on must be an array of milestone indices` };
    }

    const deps: number[] = [];
    for (const dep of rawDeps) {
      if (!Number.isInteger(dep) || dep < 0 || dep >= n || !indexSet.has(dep)) {
        return {
          valid: false,
          error: `Milestone ${idx} has out-of-bounds dependency index ${dep} (valid range: 0..${n - 1})`,
        };
      }
      if (dep === idx) {
        return {
          valid: false,
          error: `Cyclic milestone dependency detected: milestone ${idx} cannot depend on itself`,
        };
      }
      deps.push(dep);
    }
    adjacency.set(idx, deps);
  }

  // 3-color DFS cycle detection: 0 = unvisited, 1 = visiting, 2 = visited
  const state = new Map<number, number>();
  const stack: number[] = [];

  const dfs = (node: number): string | null => {
    state.set(node, 1);
    stack.push(node);

    for (const dep of adjacency.get(node) || []) {
      const depState = state.get(dep) ?? 0;
      if (depState === 1) {
        const cycleStart = stack.indexOf(dep);
        const cyclePath = [...stack.slice(cycleStart), dep].join(' -> ');
        return `Cyclic milestone dependency detected: ${cyclePath}`;
      }
      if (depState === 0) {
        const err = dfs(dep);
        if (err) return err;
      }
    }

    stack.pop();
    state.set(node, 2);
    return null;
  };

  for (const idx of indexSet) {
    if ((state.get(idx) ?? 0) === 0) {
      const cycleError = dfs(idx);
      if (cycleError) {
        return { valid: false, error: cycleError };
      }
    }
  }

  return { valid: true };
}

// ==============================================================================
// File Upload & Attachment Security Validators (#368)
// ==============================================================================

export const MAX_UPLOAD_FILE_SIZE_BYTES = 25 * 1024 * 1024; // 25 MB
export const SHA256_HEX_REGEX = /^[a-fA-F0-9]{64}$/;

export const BLOCKED_EXECUTABLE_EXTENSIONS = new Set([
  '.exe',
  '.sh',
  '.bat',
  '.cmd',
  '.com',
  '.msi',
  '.ps1',
  '.vbs',
  '.vbe',
  '.scr',
  '.pif',
  '.dll',
  '.jar',
  '.app',
  '.dmg',
  '.html',
  '.htm',
  '.xhtml',
  '.php',
  '.jsp',
]);

export const ALLOWED_UPLOAD_MIME_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'application/pdf',
  'text/plain',
  'text/markdown',
  'text/csv',
  'application/json',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/zip',
  'application/x-zip-compressed',
  'application/gzip',
  'video/mp4',
  'video/webm',
  'audio/mpeg',
]);

export const ALLOWED_UPLOAD_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.gif',
  '.pdf',
  '.txt',
  '.md',
  '.csv',
  '.json',
  '.doc',
  '.docx',
  '.xlsx',
  '.zip',
  '.gz',
  '.mp4',
  '.webm',
  '.mp3',
]);

function extractLowerExtension(nameOrPath: string): string {
  const clean = nameOrPath.split('?')[0].split('#')[0].trim().toLowerCase();
  const lastDot = clean.lastIndexOf('.');
  if (lastDot <= 0 || lastDot === clean.length - 1) return '';
  return clean.slice(lastDot);
}

/** Validates a filename against path traversal and blocked executable extensions (#368). */
export function isSafeFileName(fileName: string): { valid: boolean; reason?: string } {
  const trimmed = fileName.trim();
  if (!trimmed || trimmed.length > 255) {
    return { valid: false, reason: 'File name must be between 1 and 255 characters' };
  }
  if (trimmed.includes('..') || trimmed.includes('/') || trimmed.includes('\\')) {
    return { valid: false, reason: 'File name must not contain path traversal characters' };
  }
  const ext = extractLowerExtension(trimmed);
  if (ext && BLOCKED_EXECUTABLE_EXTENSIONS.has(ext)) {
    return { valid: false, reason: `Executable or active file extension '${ext}' is not allowed` };
  }
  return { valid: true };
}

/**
 * Validates that an attachment/deliverable URL uses a safe scheme (`https:` or `ipfs:`)
 * and does not point to a blocked executable extension (#368).
 */
export function isSafeAttachmentUrl(rawUrl: string): { valid: boolean; reason?: string } {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 2048) {
    return { valid: false, reason: 'Attachment URL must be between 1 and 2048 characters' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, reason: 'Attachment URL must be a valid https:// or ipfs:// URL' };
  }

  const protocol = parsed.protocol.toLowerCase();
  if (protocol !== 'https:' && protocol !== 'ipfs:') {
    return {
      valid: false,
      reason: `Disallowed URL scheme '${protocol}'. Only https:// and ipfs:// URLs are permitted`,
    };
  }

  const ext = extractLowerExtension(parsed.pathname);
  if (ext && BLOCKED_EXECUTABLE_EXTENSIONS.has(ext)) {
    return {
      valid: false,
      reason: `Executable or active file extension '${ext}' is not allowed in attachment URLs`,
    };
  }

  return { valid: true };
}

export const sha256Schema = z
  .string()
  .trim()
  .regex(SHA256_HEX_REGEX, 'sha256 must be a valid 64-character hexadecimal digest');

const safeAttachmentUrlSchema = z
  .string()
  .trim()
  .min(1, 'Attachment URL is required')
  .superRefine((val, ctx) => {
    const check = isSafeAttachmentUrl(val);
    if (!check.valid) {
      ctx.addIssue({ code: 'custom', message: check.reason || 'Unsafe attachment URL' });
    }
  });

const safeFileNameSchema = z
  .string()
  .trim()
  .min(1, 'File name is required')
  .max(255)
  .superRefine((val, ctx) => {
    const check = isSafeFileName(val);
    if (!check.valid) {
      ctx.addIssue({ code: 'custom', message: check.reason || 'Unsafe file name' });
    }
  });

export const projectAttachmentSchema = z.union([
  safeAttachmentUrlSchema,
  z
    .object({
      name: safeFileNameSchema.optional(),
      file_name: safeFileNameSchema.optional(),
      url: safeAttachmentUrlSchema.optional(),
      file_url: safeAttachmentUrlSchema.optional(),
      type: z.string().trim().max(128).optional(),
      file_type: z.string().trim().max(128).optional(),
      size: z.number().nonnegative().max(MAX_UPLOAD_FILE_SIZE_BYTES, 'File size exceeds 25 MB limit').optional(),
      file_size: z.number().nonnegative().max(MAX_UPLOAD_FILE_SIZE_BYTES, 'File size exceeds 25 MB limit').optional(),
      sha256: sha256Schema.optional(),
    })
    .refine((obj) => Boolean(obj.url || obj.file_url), {
      message: 'Attachment object must include a valid url or file_url',
      path: ['url'],
    }),
]);

export const presignedUploadSchema = z
  .object({
    file_name: safeFileNameSchema,
    file_type: z.string().trim().min(1, 'file_type is required').max(128),
    file_size: z
      .number()
      .int('file_size must be an integer number of bytes')
      .positive('file_size must be greater than 0')
      .max(MAX_UPLOAD_FILE_SIZE_BYTES, 'File size exceeds 25 MB limit'),
    sha256: sha256Schema,
  })
  .superRefine((data, ctx) => {
    const mime = data.file_type.toLowerCase();
    if (!ALLOWED_UPLOAD_MIME_TYPES.has(mime)) {
      ctx.addIssue({
        code: 'custom',
        path: ['file_type'],
        message: `Unsupported file MIME type '${data.file_type}'`,
      });
    }
    const ext = extractLowerExtension(data.file_name);
    if (!ext || !ALLOWED_UPLOAD_EXTENSIONS.has(ext)) {
      ctx.addIssue({
        code: 'custom',
        path: ['file_name'],
        message: `Unsupported file extension '${ext || '(none)'}'`,
      });
    }
  });

export type PresignedUploadInput = z.infer<typeof presignedUploadSchema>;

/**
 * Normalizes a Stellar account address to its canonical uppercase form (#342).
 * Returns null when the value is not a valid Ed25519 `G...` public key.
 */
export function normalizeStellarAddress(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toUpperCase();
  return StrKey.isValidEd25519PublicKey(normalized) ? normalized : null;
}

export function normalizeContractId(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toUpperCase();
  return StrKey.isValidContract(normalized) ? normalized : null;
}

export function normalizeTokenIdentifier(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const upper = trimmed.toUpperCase();
  if (StrKey.isValidContract(upper)) return upper;
  const colonIdx = trimmed.indexOf(':');
  if (colonIdx > 0) {
    const code = trimmed.slice(0, colonIdx).trim();
    const issuer = trimmed.slice(colonIdx + 1).trim().toUpperCase();
    if (/^[A-Za-z0-9]{1,12}$/.test(code) && StrKey.isValidEd25519PublicKey(issuer)) {
      return `${code.toUpperCase()}:${issuer}`;
    }
  }
  return null;
}

export const stellarPublicKeySchema = z
  .string()
  .transform((v) => v.trim().toUpperCase())
  .refine((v) => StrKey.isValidEd25519PublicKey(v), {
    message: 'Must be a valid Stellar G... public key',
  });

export const sorobanContractIdSchema = z
  .string()
  .transform((v) => v.trim().toUpperCase())
  .refine((v) => StrKey.isValidContract(v), {
    message: 'Must be a valid Soroban C... contract ID',
  });

const optionalContractId = (label: string) =>
  z
    .string()
    .optional()
    .transform((v, ctx): string | undefined => {
      if (v === undefined || v.trim() === '') return undefined;
      const normalized = normalizeContractId(v);
      if (!normalized) {
        ctx.addIssue({ code: 'custom', message: `${label} must be a valid Soroban C... contract ID` });
        return z.NEVER;
      }
      return normalized;
    });

const optionalTokenAddress = () =>
  z
    .string()
    .optional()
    .transform((v, ctx): string | undefined => {
      if (v === undefined || v.trim() === '') return undefined;
      const normalized = normalizeTokenIdentifier(v);
      if (!normalized) {
        ctx.addIssue({
          code: 'custom',
          message: 'token_address must be a valid C... contract ID or CODE:G... asset identifier',
        });
        return z.NEVER;
      }
      return normalized;
    });

/** Optional Stellar `G...` public key, normalized to uppercase; empty string is treated as absent. */
const optionalStellarAddress = (label: string) =>
  z
    .string()
    .optional()
    .transform((v, ctx): string | undefined => {
      if (v === undefined || v.trim() === '') return undefined;
      const normalized = normalizeStellarAddress(v);
      if (!normalized) {
        ctx.addIssue({ code: 'custom', message: `${label} must be a valid Stellar G... public key` });
        return z.NEVER;
      }
      return normalized;
    });

export const projectSchema = z.object({
  title: z.string().min(3, 'Title must be at least 3 characters').max(200, 'Title is too long'),
  description: z.string().optional(),
  category: z.string().min(1, 'Category is required'),
  custom_category: z.string().optional(),
  budget: z.number().positive('Budget must be greater than 0'),
  deadline: z.string().optional(),
  visibility: z.string().optional(),
  attachments: z.array(projectAttachmentSchema).optional(),
  /**
   * Ignored as a source of truth: the client is always the authenticated wallet (#342).
   * If supplied it must match the session address, otherwise the request is rejected with 403.
   */
  client_address: optionalStellarAddress('Client wallet address'),
  freelancer_address: optionalStellarAddress('Freelancer wallet address'),
  status: z.string().optional(),
  contract_id: optionalContractId('Contract ID'),
  project_id_onchain: z.union([z.number(), z.string(), z.bigint()]).optional(),
  token: z.enum(['USDC', 'EURC', 'XLM', 'PYUSD']).optional().default('USDC'),
  token_address: optionalTokenAddress(),
  yield_enabled: z.boolean().optional().default(false),
  estimated_yield: z.number().optional().default(0),
  blend_pool_address: optionalContractId('Blend pool address'),
  retainer_config: z.any().optional(),
  milestones: z.array(z.any()).optional()
});

export type ProjectFormData = z.infer<typeof projectSchema>;

export const PROJECT_STATUSES = ['draft', 'open', 'in_progress', 'disputed', 'completed', 'cancelled'] as const;
export type ProjectStatus = (typeof PROJECT_STATUSES)[number];

export const updateProjectSchema = z.object({
  status: z.enum(PROJECT_STATUSES).optional(),
  contract_id: optionalContractId('Contract ID'),
  project_id_onchain: z.union([z.number(), z.string().min(1), z.bigint()]).optional(),
  freelancer_address: optionalStellarAddress('Freelancer wallet address'),
  arbiter_address: optionalStellarAddress('Arbiter wallet address'),
});

export type UpdateProjectData = z.infer<typeof updateProjectSchema>;

export const milestoneSchema = z.object({
  title: z.string().min(2, 'Title must be at least 2 characters').max(150, 'Title is too long'),
  description: z.string().optional(),
  amount: z.number().positive('Amount must be greater than 0'),
  due_date: z.string().optional(),
  start_date: z.string().optional(),
  depends_on: z.array(z.number().int().nonnegative()).optional(),
  milestone_index: z.number().int().nonnegative('Order must be a non-negative integer').optional(),
  revision_limit: z.number().int().nonnegative('Revision limit must be non-negative').optional().default(0),
  deliverable_type: z.string().optional(),
});

export const milestoneArraySchema = z.array(milestoneSchema);
export type MilestoneFormData = z.infer<typeof milestoneSchema>;

export const proposalSchema = z.object({
  project_id: z.string().min(1, 'Project ID is required'),
  freelancer_address: stellarPublicKeySchema,
  cover_note: z.string().min(5, 'Cover note must be at least 5 characters'),
  portfolio_url: z.string().url('Invalid portfolio URL').optional().or(z.literal('')),
});

export type ProposalFormData = z.infer<typeof proposalSchema>;

export const updateProposalStatusSchema = z.object({
  status: z.union([z.literal('accepted'), z.literal('denied'), z.literal('pending')]),
  project_id_onchain: z.union([z.number(), z.string(), z.bigint()]).optional(),
  escrow_tx_hash: z.string().optional(),
  assign_tx_hash: z.string().optional(),
});

export type UpdateProposalStatusData = z.infer<typeof updateProposalStatusSchema>;

export const updateMilestoneStatusSchema = z.object({
  status: z.union([
    z.literal('pending'),
    z.literal('submitted'),
    z.literal('in_revision'),
    z.literal('approved'),
    z.literal('disputed'),
  ]),
  actor_address: z.string().optional(),
  deliverable_hash: z.string().optional(),
  deliverable_url: safeAttachmentUrlSchema.optional().or(z.literal('')),
  deliverable_notes: z.string().optional(),
  revision_note: z.string().optional(),
});

export type UpdateMilestoneStatusData = z.infer<typeof updateMilestoneStatusSchema>;

export const requestRevisionSchema = z.object({
  revision_note: z.string().min(3, 'Revision note must be at least 3 characters'),
  revision_checklist: z.array(z.string().min(1)).max(12).optional(),
  revision_attachments: z
    .array(
      z.object({
        name: safeFileNameSchema,
        size: z.number().nonnegative().max(MAX_UPLOAD_FILE_SIZE_BYTES, 'File size exceeds 25 MB limit').optional(),
        type: z.string().optional(),
        url: safeAttachmentUrlSchema,
        sha256: sha256Schema.optional(),
      })
    )
    .max(3)
    .optional(),
  actor_address: z.string().optional(),
});

export type RequestRevisionData = z.infer<typeof requestRevisionSchema>;

export const counterOfferMilestoneSchema = z.object({
  milestone_index: z.number().int().nonnegative(),
  title: z.string().min(1).max(200).optional(),
  amount: z.number().positive('Counter-offer amounts must be greater than 0'),
  due_date: z.string().optional(),
});

export const counterOfferSchema = z.object({
  action: z.enum(['counter', 'accept', 'decline']),
  milestones: z
    .array(counterOfferMilestoneSchema)
    .min(1)
    .max(60)
    .refine(
      (terms) => new Set(terms.map((t) => t.milestone_index)).size === terms.length,
      { message: 'Counter-offer milestone_index values must be unique' }
    )
    .optional(),
  note: z.string().max(2000).optional(),
  /** @deprecated Ignored by the server: the actor is always the authenticated wallet (#345). */
  actor_address: z.string().optional(),
});

export type CounterOfferData = z.infer<typeof counterOfferSchema>;

const starRating = z.number().int().min(1, 'Ratings must be between 1 and 5').max(5, 'Ratings must be between 1 and 5');
export const MAX_REVIEW_COMMENT_LENGTH = 2000;

/**
 * Accepts either an overall `rating`, or the three category scores sent by the review modal, in
 * which case the overall rating is their mean. `testimonial` is the modal's name for `comment`.
 */
export const reviewSchema = z
  .object({
    rating: starRating.optional(),
    quality: starRating.optional(),
    communication: starRating.optional(),
    timeliness: starRating.optional(),
    comment: z.string().trim().max(MAX_REVIEW_COMMENT_LENGTH, 'Comment is too long').optional(),
    testimonial: z.string().trim().max(MAX_REVIEW_COMMENT_LENGTH, 'Comment is too long').optional(),
    skills: z.array(z.string().trim().min(1).max(60)).max(20).optional().default([]),
    signature: z.string().trim().min(1).max(256).optional(),
  })
  .refine(
    (r) =>
      r.rating !== undefined ||
      (r.quality !== undefined && r.communication !== undefined && r.timeliness !== undefined),
    { message: 'Provide rating, or all of quality, communication and timeliness', path: ['rating'] }
  );

export type ReviewFormData = z.infer<typeof reviewSchema>;

export const createDisputeSchema = z.object({
  project_id: z.string().min(1, 'project_id is required'),
  /** Omit to dispute the project as a whole. */
  milestone_id: z.string().min(1).optional(),
  reason: z.string().trim().min(10, 'Reason must be at least 10 characters').max(5000, 'Reason is too long'),
});

export const disputeEvidenceSchema = z.object({
  file_name: safeFileNameSchema,
  // Only link schemes that are safe to render; rejects javascript:, data:, file:, executables, etc.
  file_url: safeAttachmentUrlSchema,
  file_type: z.string().trim().max(100).optional(),
  file_size: z.number().int().nonnegative().max(MAX_UPLOAD_FILE_SIZE_BYTES, 'File size exceeds 25 MB limit').optional(),
  content_hash: z.string().trim().max(128).optional(),
  description: z.string().trim().max(2000).optional(),
});

export const resolveDisputeSchema = z.object({
  resolution_details: z
    .string()
    .trim()
    .min(10, 'resolution_details must be at least 10 characters')
    .max(5000, 'resolution_details is too long'),
});

// ==============================================================================
// Additional Shared API Request/Response Schemas (OpenAPI 3.1 / #482)
// ==============================================================================

export const authVerifySchema = z.object({
  transaction: z.string().min(1, 'Signed SEP-0010 challenge transaction XDR is required'),
  email: z.string().email('Valid email address is required').optional(),
});

export type AuthVerifyInput = z.infer<typeof authVerifySchema>;

export const createMilestonesRequestSchema = z.object({
  projectId: z.string().min(1, 'Project ID is required'),
  milestones: milestoneArraySchema,
});

export type CreateMilestonesRequestInput = z.infer<typeof createMilestonesRequestSchema>;

export const connectWalletSchema = z.object({
  stellar_address: stellarPublicKeySchema,
  email: z.string().email('Valid email address is required').optional(),
});

export type ConnectWalletInput = z.infer<typeof connectWalletSchema>;

const notificationIntervalsSchema = z.object({
  '7d': z.boolean().optional(),
  '3d': z.boolean().optional(),
  '24h': z.boolean().optional(),
  '2h': z.boolean().optional(),
});

const notificationChannelsSchema = z.object({
  in_app: z.boolean().optional(),
  browser_push: z.boolean().optional(),
  telegram: z.boolean().optional(),
});

export const notificationPreferencesSchema = z.object({
  preferences: z
    .object({
      intervals: notificationIntervalsSchema.optional(),
      channels: notificationChannelsSchema.optional(),
      telegramChatId: z.string().max(128).optional(),
      telegram_chat_id: z.string().max(128).optional(),
    })
    .optional(),
  intervals: notificationIntervalsSchema.optional(),
  channels: notificationChannelsSchema.optional(),
  telegramChatId: z.string().max(128).optional(),
  telegram_chat_id: z.string().max(128).optional(),
});

export type NotificationPreferencesInput = z.infer<typeof notificationPreferencesSchema>;

export const sendMessageSchema = z.object({
  sender_address: stellarPublicKeySchema.optional(),
  receiver_address: stellarPublicKeySchema,
  content: z.string().trim().min(1, 'Message content is required').max(10_000),
});

export type SendMessageInput = z.infer<typeof sendMessageSchema>;

export const apiErrorSchema = z.object({
  error: z.string(),
  details: z.any().optional(),
  requestId: z.string().optional(),
});
