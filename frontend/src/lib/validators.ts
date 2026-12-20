import { z } from 'zod';

export const step1OverviewSchema = z.object({
  title: z.string().min(5, 'Title must be at least 5 characters').max(100, 'Title is too long'),
  description: z
    .string()
    .min(20, 'Description must be at least 20 characters')
    .max(2000, 'Description is too long'),
  category: z.enum(['Development', 'Design', 'Writing', 'Marketing', 'Other'], {
    message: 'Invalid category selected',
  }),
  custom_category: z.string().optional(),
  visibility: z.enum(['Public', 'Private'], {
    message: 'Visibility must be Public or Private',
  }),
});

export const step2MilestonesSchema = z.object({
  budget: z
    .number()
    .positive('Budget must be greater than 0')
    .max(1000000, 'Budget exceeds maximum limit'),
  deadline: z
    .string()
    .refine((val) => !isNaN(Date.parse(val)), {
      message: 'Invalid deadline date',
    })
    .refine(
      (val) => {
        const selectedDate = new Date(val);
        const today = new Date();
        today.setHours(0, 0, 0, 0);
        return selectedDate >= today;
      },
      {
        message: 'Deadline cannot be in the past',
      }
    ),
});

export const step3TokenYieldSchema = z.object({
  token: z.enum(['USDC', 'EURC', 'XLM', 'PYUSD']),
  token_address: z.string().optional(),
  yield_enabled: z.boolean().optional().default(false),
  estimated_yield: z.number().optional().default(0),
  blend_pool_address: z.string().optional(),
});

export const projectSchema = z.object({
  title: z.string().min(5, 'Title must be at least 5 characters').max(100, 'Title is too long'),
  description: z
    .string()
    .min(20, 'Description must be at least 20 characters')
    .max(2000, 'Description is too long'),
  category: z.enum(['Development', 'Design', 'Writing', 'Marketing', 'Other'], {
    message: 'Invalid category selected',
  }),
  custom_category: z.string().optional(),
  budget: z
    .number()
    .positive('Budget must be greater than 0')
    .max(1000000, 'Budget exceeds maximum limit'),
  deadline: z
    .string()
    .refine((val) => !isNaN(Date.parse(val)), {
      message: 'Invalid deadline date',
    })
    .refine(
      (val) => {
        const selectedDate = new Date(val);
        const today = new Date();
        today.setHours(0, 0, 0, 0);
        return selectedDate >= today;
      },
      {
        message: 'Deadline cannot be in the past',
      }
    ),
  visibility: z.enum(['Public', 'Private'], {
    message: 'Visibility must be Public or Private',
  }),
  attachments: z.array(z.any()).optional(),
  client_address: z.string().min(1, 'Client address is required'),
  token: z.enum(['USDC', 'EURC', 'XLM', 'PYUSD']).optional().default('USDC'),
  token_address: z.string().optional(),
  yield_enabled: z.boolean().optional().default(false),
  estimated_yield: z.number().optional().default(0),
  blend_pool_address: z.string().optional(),
});

export type ProjectFormData = z.infer<typeof projectSchema>;

export const milestoneSchema = z.object({
  title: z.string().min(3, 'Title must be at least 3 characters').max(100, 'Title is too long'),
  description: z.string().optional(),
  amount: z.number().positive('Amount must be greater than 0'),
  due_date: z
    .string()
    .refine((val) => !isNaN(Date.parse(val)), {
      message: 'Invalid deadline date',
    })
    .refine(
      (val) => {
        const selectedDate = new Date(val);
        const today = new Date();
        today.setHours(0, 0, 0, 0);
        return selectedDate >= today;
      },
      {
        message: 'Deadline cannot be in the past',
      }
    ),
  milestone_index: z.number().int().nonnegative('Order must be a non-negative integer'),
  revision_limit: z.number().int().nonnegative('Revision limit must be non-negative').default(0),
  deliverable_type: z.string().min(1, 'Deliverable type is required'),
});

export const milestoneArraySchema = z
  .array(milestoneSchema)
  .min(1, 'At least one milestone is required');
export type MilestoneFormData = z.infer<typeof milestoneSchema>;

export const GITHUB_PR_URL_PATTERN =
  /^https?:\/\/(?:www\.)?github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/pull\/([1-9]\d*)\/?(?:[?#][^\s]*)?$/i;

export interface GitHubPullRequestRef {
  owner: string;
  repo: string;
  number: number;
  url: string;
}

export interface GitHubPrVerification {
  verified: boolean;
  state?: string;
  title?: string;
  reason?: string;
  unverifiable?: boolean;
}

export function parseGitHubPullRequestUrl(value: string): GitHubPullRequestRef | null {
  if (typeof value !== 'string') return null;
  const match = GITHUB_PR_URL_PATTERN.exec(value.trim());
  if (!match) return null;
  return {
    owner: match[1],
    repo: match[2],
    number: Number(match[3]),
    url: `https://github.com/${match[1]}/${match[2]}/pull/${match[3]}`,
  };
}

export function isGitHubPullRequestUrl(value: string): boolean {
  return parseGitHubPullRequestUrl(value) !== null;
}

export const githubPrUrlSchema = z.string().refine(isGitHubPullRequestUrl, {
  message: 'Enter a valid GitHub pull request URL (https://github.com/owner/repo/pull/123)',
});

export async function verifyGitHubPullRequest(
  url: string,
  fetchImpl: typeof fetch = fetch
): Promise<GitHubPrVerification> {
  const ref = parseGitHubPullRequestUrl(url);
  if (!ref) {
    return { verified: false, reason: 'Enter a valid GitHub pull request URL.' };
  }

  try {
    const response = await fetchImpl(
      `https://api.github.com/repos/${ref.owner}/${ref.repo}/pulls/${ref.number}`,
      {
        headers: { Accept: 'application/vnd.github+json' },
      }
    );

    if (response.status === 404) {
      return { verified: false, reason: 'Repository or pull request is not accessible.' };
    }
    if (response.status === 403 || response.status === 429) {
      return {
        verified: false,
        reason: 'GitHub rate limit reached; accessibility could not be confirmed.',
        unverifiable: true,
      };
    }
    if (!response.ok) {
      return {
        verified: false,
        reason: `GitHub responded with status ${response.status}.`,
        unverifiable: true,
      };
    }

    const data = (await response.json()) as { number?: number; state?: string; title?: string };
    if (data?.number !== ref.number) {
      return {
        verified: false,
        reason: 'GitHub returned a different pull request.',
        unverifiable: true,
      };
    }
    return { verified: true, state: data.state, title: data.title };
  } catch {
    return {
      verified: false,
      reason: 'Could not reach GitHub to verify this link.',
      unverifiable: true,
    };
  }
}

export const deliverableFileSchema = z.object({
  name: z.string().min(1),
  size: z.number().nonnegative(),
  type: z.string(),
});

export const MAX_DELIVERABLE_FILES = 50;

export const HTTPS_URL_PATTERN = /^https:\/\/[A-Za-z0-9_.-]+(?:\.[A-Za-z0-9_.-]+)+(?:\/[^\s]*)?$/i;

export const httpsUrlSchema = z
  .string()
  .trim()
  .regex(
    HTTPS_URL_PATTERN,
    'URL must be a valid external HTTPS link (e.g., https://github.com/..., https://figma.com/...)'
  );

export const proposalSchema = z.object({
  coverNote: z.string().trim().min(20, 'Proposal cover note must be at least 20 characters'),
  bidAmount: z.number().positive('Bid amount must be greater than 0'),
  estimatedDays: z.number().int().positive('Estimated days must be a positive integer'),
  portfolioLinks: z.array(httpsUrlSchema).optional().default([]),
});

export const ProposalSchema = proposalSchema;
export type ProposalFormData = z.infer<typeof proposalSchema>;

export const deliverableSchema = z.object({
  notes: z.string().trim().min(10, 'Deliverable notes must be at least 10 characters'),
  deliverableLinks: z.array(httpsUrlSchema).optional().default([]),
  githubPrUrls: z
    .array(githubPrUrlSchema)
    .max(10, 'At most 10 pull request links are allowed')
    .optional()
    .default([]),
  files: z.array(deliverableFileSchema).max(20, 'At most 20 files are allowed').optional(),
});

export const DeliverableSchema = deliverableSchema;
export type DeliverableFormData = z.infer<typeof deliverableSchema>;

export function validateProposal(data: Partial<ProposalFormData>): Record<string, string> {
  const result = proposalSchema.safeParse(data);
  if (result.success) return {};
  const errors: Record<string, string> = {};
  for (const issue of result.error.issues) {
    const field = issue.path[0];
    if (field && !errors[String(field)]) {
      errors[String(field)] = issue.message;
    }
  }
  return errors;
}

export function validateDeliverable(data: Partial<DeliverableFormData>): Record<string, string> {
  const result = deliverableSchema.safeParse(data);
  if (result.success) return {};
  const errors: Record<string, string> = {};
  for (const issue of result.error.issues) {
    const field = issue.path[0];
    if (field && !errors[String(field)]) {
      errors[String(field)] = issue.message;
    }
  }
  return errors;
}

export const deliverableSubmissionSchema = z.object({
  notes: z.string().trim().min(20, 'Add a summary of at least 20 characters'),
  githubPrUrls: z.array(githubPrUrlSchema).max(10, 'At most 10 pull request links are allowed'),
  files: z
    .array(deliverableFileSchema)
    .max(MAX_DELIVERABLE_FILES, `At most ${MAX_DELIVERABLE_FILES} files are allowed`)
    .optional(),
});

/**
 * Validates external URLs to prevent javascript:, data:text/html, file:, and vbscript: attacks.
 * Normalizes IPFS gateway URLs.
 * @param rawUrl - The URL to validate
 * @param options - Configuration for safe URL validation
 * @returns Safe URL string or null if validation fails
 */
export function toSafeExternalUrl(
  rawUrl: string | null | undefined,
  options?: { allowBlob?: boolean }
): string | null {
  if (!rawUrl || typeof rawUrl !== 'string') {
    return null;
  }

  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return null;
  }

  // Normalize to lowercase for case-insensitive protocol detection
  const lowercased = trimmed.toLowerCase();

  // Block dangerous protocols (including obfuscations with control characters)
  const dangerousProtocols = ['javascript:', 'data:text/html', 'vbscript:', 'file:'];

  // Check for dangerous protocols, accounting for potential whitespace/unicode obfuscation
  const normalizedForCheck = lowercased.replace(/[\s\u0000-\u001f\u007f-\u009f]/g, '');
  for (const protocol of dangerousProtocols) {
    if (normalizedForCheck.startsWith(protocol)) {
      return null;
    }
  }

  // Also check for data: with text/html in the middle
  if (lowercased.includes('data:') && lowercased.includes('text/html')) {
    return null;
  }

  // Allow blob: URLs for local previews if enabled
  if (options?.allowBlob && lowercased.startsWith('blob:')) {
    return trimmed;
  }

  // Block blob: URLs by default
  if (lowercased.startsWith('blob:')) {
    return null;
  }

  // Allow HTTPS URLs
  if (lowercased.startsWith('https://')) {
    return trimmed;
  }

  // Allow HTTP localhost in development
  if (lowercased.startsWith('http://localhost') || lowercased.startsWith('http://127.0.0.1')) {
    return trimmed;
  }

  // Normalize IPFS gateway URLs
  if (lowercased.startsWith('ipfs://')) {
    // Extract CID from ipfs://Qm... or ipfs://bafyrei...
    const match = /^ipfs:\/\/([a-zA-Z0-9]+)(\/.+)?$/i.exec(trimmed);
    if (match) {
      const cid = match[1];
      const path = match[2] || '';
      // Return normalized HTTPS gateway URL
      return `https://ipfs.io/ipfs/${cid}${path}`;
    }
    return null;
  }

  // Reject anything else
  return null;
}

/**
 * Checks if a URL is safe without normalizing it.
 * Returns true if toSafeExternalUrl would return a non-null value.
 */
export function isSafeExternalUrl(
  url: string | null | undefined,
  options?: { allowBlob?: boolean }
): boolean {
  return toSafeExternalUrl(url, options) !== null;
}
