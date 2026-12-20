import { describe, it, expect, vi } from 'vitest';
import {
  projectSchema,
  milestoneSchema,
  milestoneArraySchema,
  parseGitHubPullRequestUrl,
  isGitHubPullRequestUrl,
  verifyGitHubPullRequest,
  deliverableSubmissionSchema,
  proposalSchema,
  deliverableSchema,
  httpsUrlSchema,
  validateProposal,
  validateDeliverable,
  toSafeExternalUrl,
  isSafeExternalUrl,
} from './validators';

describe('Frontend Form Validators', () => {
  const futureDate = new Date(Date.now() + 86400000 * 7).toISOString().split('T')[0];

  it('validates correct project form data', () => {
    const validProject = {
      title: 'Soroban Milestone Escrow Application',
      description:
        'Comprehensive milestone payment escrow built on Stellar blockchain infrastructure.',
      category: 'Development',
      budget: 2500,
      deadline: futureDate,
      visibility: 'Public',
      client_address: 'GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFOGOF2W2GOGC25NC47WG',
      token: 'USDC',
      yield_enabled: true,
      estimated_yield: 12.5,
    };

    const result = projectSchema.safeParse(validProject);
    expect(result.success).toBe(true);
  });

  it('rejects title shorter than 5 characters', () => {
    const invalidProject = {
      title: 'Esc',
      description:
        'Comprehensive milestone payment escrow built on Stellar blockchain infrastructure.',
      category: 'Development',
      budget: 1000,
      deadline: futureDate,
      visibility: 'Public',
      client_address: 'GBRP...',
    };

    const result = projectSchema.safeParse(invalidProject);
    expect(result.success).toBe(false);
  });

  it('validates milestone specification and array requirements', () => {
    const validMilestone = {
      title: 'UI Mockups and Architecture Spec',
      amount: 1000,
      due_date: futureDate,
      milestone_index: 0,
      revision_limit: 2,
      deliverable_type: 'Figma and GitHub Docs',
    };

    expect(milestoneSchema.safeParse(validMilestone).success).toBe(true);
    expect(milestoneArraySchema.safeParse([validMilestone]).success).toBe(true);
    expect(milestoneArraySchema.safeParse([]).success).toBe(false); // At least 1 required
  });
});

describe('HTTPS URL Validation', () => {
  it('accepts valid HTTPS URLs for deliverables and portfolios', () => {
    expect(httpsUrlSchema.safeParse('https://github.com/stellar/soroban').success).toBe(true);
    expect(httpsUrlSchema.safeParse('https://figma.com/@designer/prototype').success).toBe(true);
    expect(httpsUrlSchema.safeParse('https://demo.app.com/preview').success).toBe(true);
  });

  it('rejects non-HTTPS, relative or malformed URLs', () => {
    expect(httpsUrlSchema.safeParse('http://insecure.site').success).toBe(false);
    expect(httpsUrlSchema.safeParse('javascript:alert(1)').success).toBe(false);
    expect(httpsUrlSchema.safeParse('/relative/path').success).toBe(false);
    expect(httpsUrlSchema.safeParse('not-a-url').success).toBe(false);
  });
});

describe('Proposal and Deliverable Client-Side Zod Schemas', () => {
  it('validates proposal with >= 20 char cover notes, positive bid, and valid links', () => {
    const validProposal = {
      coverNote: 'I have extensive experience with Rust and Stellar Soroban smart contracts.',
      bidAmount: 1500,
      estimatedDays: 14,
      portfolioLinks: ['https://github.com/freelancer', 'https://figma.com/designs'],
    };
    expect(proposalSchema.safeParse(validProposal).success).toBe(true);
    expect(validateProposal(validProposal)).toEqual({});
  });

  it('rejects proposal cover note shorter than 20 characters', () => {
    const shortProposal = {
      coverNote: 'Too short note',
      bidAmount: 100,
      estimatedDays: 2,
    };
    const res = proposalSchema.safeParse(shortProposal);
    expect(res.success).toBe(false);

    const errors = validateProposal(shortProposal);
    expect(errors.coverNote).toContain('at least 20 characters');
  });

  it('validates deliverable with >= 10 char notes and valid deliverable links', () => {
    const validDeliverable = {
      notes: 'Completed all Soroban contracts and frontend integration.',
      deliverableLinks: ['https://github.com/trustpay-escrow/trustpay-escrow/pull/100'],
    };
    expect(deliverableSchema.safeParse(validDeliverable).success).toBe(true);
    expect(validateDeliverable(validDeliverable)).toEqual({});
  });

  it('rejects deliverable notes shorter than 10 characters', () => {
    const shortDeliverable = {
      notes: 'Done!',
    };
    const res = deliverableSchema.safeParse(shortDeliverable);
    expect(res.success).toBe(false);

    const errors = validateDeliverable(shortDeliverable);
    expect(errors.notes).toContain('at least 10 characters');
  });
});

describe('GitHub pull request URL validation', () => {
  const validUrls = [
    'https://github.com/Abidoyesimze/trustpay-escrow/pull/130',
    'http://github.com/owner/repo-name/pull/42/',
    'https://www.github.com/Owner.Name/repo_name/pull/7?diff=split#files',
    'https://github.com/a/b/pull/1',
  ];

  const invalidUrls = [
    'https://github.com/owner/repo/issues/130',
    'https://github.com/owner/repo/pull',
    'https://github.com/owner/repo/pull/0',
    'https://github.com/owner/repo/pull/abc',
    'https://gitlab.com/owner/repo/pull/130',
    'javascript:alert(1)//github.com/owner/repo/pull/1',
    'https://github.com/owner/repo/pull/12/files',
    '',
  ];

  it('accepts well-formed GitHub pull request URLs', () => {
    for (const url of validUrls) {
      expect(isGitHubPullRequestUrl(url), url).toBe(true);
    }
  });

  it('rejects malformed, non-GitHub, and non-pull URLs', () => {
    for (const url of invalidUrls) {
      expect(isGitHubPullRequestUrl(url), url).toBe(false);
    }
  });

  it('extracts owner, repository, and pull number', () => {
    expect(
      parseGitHubPullRequestUrl('https://github.com/Abidoyesimze/trustpay-escrow/pull/130')
    ).toEqual({
      owner: 'Abidoyesimze',
      repo: 'trustpay-escrow',
      number: 130,
      url: 'https://github.com/Abidoyesimze/trustpay-escrow/pull/130',
    });
    expect(parseGitHubPullRequestUrl('not a url')).toBeNull();
  });

  it('verifies repository accessibility through the GitHub API', async () => {
    const okFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ number: 130, state: 'open', title: 'Add globe' }),
    });
    const result = await verifyGitHubPullRequest(
      'https://github.com/owner/repo/pull/130',
      okFetch as unknown as typeof fetch
    );
    expect(result).toMatchObject({ verified: true, state: 'open', title: 'Add globe' });
    expect(okFetch).toHaveBeenCalledWith(
      'https://api.github.com/repos/owner/repo/pulls/130',
      expect.objectContaining({ headers: expect.any(Object) })
    );

    const missingFetch = vi
      .fn()
      .mockResolvedValue({ ok: false, status: 404, json: async () => ({}) });
    await expect(
      verifyGitHubPullRequest(
        'https://github.com/owner/repo/pull/130',
        missingFetch as unknown as typeof fetch
      )
    ).resolves.toMatchObject({ verified: false });

    expect(
      (await verifyGitHubPullRequest('not a url', okFetch as unknown as typeof fetch)).verified
    ).toBe(false);
  });

  it('validates the complete deliverable submission payload', () => {
    const payload = {
      notes: 'Implemented the milestone deliverables with tests and documentation.',
      githubPrUrls: ['https://github.com/owner/repo/pull/42'],
      files: [{ name: 'architecture.png', size: 2048, type: 'image/png' }],
    };
    expect(deliverableSubmissionSchema.safeParse(payload).success).toBe(true);
    expect(
      deliverableSubmissionSchema.safeParse({
        ...payload,
        githubPrUrls: ['https://github.com/owner/repo/issues/1'],
      }).success
    ).toBe(false);
  });
});

describe('Safe External URL Validation (toSafeExternalUrl)', () => {
  describe('blocks dangerous protocols', () => {
    it('blocks javascript: URIs', () => {
      expect(toSafeExternalUrl('javascript:alert(1)')).toBeNull();
      expect(toSafeExternalUrl('javascript:void(0)')).toBeNull();
      expect(toSafeExternalUrl('javascript:console.log("xss")')).toBeNull();
    });

    it('blocks mixed-case javascript: URIs', () => {
      expect(toSafeExternalUrl('JaVaScRiPt:alert(1)')).toBeNull();
      expect(toSafeExternalUrl('JAVASCRIPT:alert(1)')).toBeNull();
      expect(toSafeExternalUrl('jAvAsCrIpT:alert(1)')).toBeNull();
    });

    it('blocks javascript: with control character padding', () => {
      expect(toSafeExternalUrl(' javascript:alert(1)')).toBeNull();
      expect(toSafeExternalUrl('javascript\x00:alert(1)')).toBeNull();
      expect(toSafeExternalUrl('java\t\nscript:alert(1)')).toBeNull();
    });

    it('blocks vbscript: URIs', () => {
      expect(toSafeExternalUrl('vbscript:msgbox(1)')).toBeNull();
      expect(toSafeExternalUrl('VBScript:alert(1)')).toBeNull();
    });

    it('blocks file: URIs', () => {
      expect(toSafeExternalUrl('file:///etc/passwd')).toBeNull();
      expect(toSafeExternalUrl('file://C:\\Windows\\System32')).toBeNull();
    });

    it('blocks data:text/html URIs', () => {
      expect(toSafeExternalUrl('data:text/html,<script>alert(1)</script>')).toBeNull();
      expect(
        toSafeExternalUrl('data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==')
      ).toBeNull();
    });
  });

  describe('allows safe HTTPS URLs', () => {
    it('allows valid HTTPS URLs', () => {
      expect(toSafeExternalUrl('https://github.com/stellar/soroban')).toBe(
        'https://github.com/stellar/soroban'
      );
      expect(toSafeExternalUrl('https://figma.com/@designer/prototype')).toBe(
        'https://figma.com/@designer/prototype'
      );
      expect(toSafeExternalUrl('https://demo.app.com/preview?page=1&id=123')).toBe(
        'https://demo.app.com/preview?page=1&id=123'
      );
    });

    it('preserves query strings and fragments', () => {
      const url = 'https://example.com/path?query=value#section';
      expect(toSafeExternalUrl(url)).toBe(url);
    });
  });

  describe('handles localhost in development', () => {
    it('allows http://localhost URLs', () => {
      expect(toSafeExternalUrl('http://localhost:3000')).toBe('http://localhost:3000');
      expect(toSafeExternalUrl('http://localhost:3000/api/data')).toBe(
        'http://localhost:3000/api/data'
      );
    });

    it('allows http://127.0.0.1 URLs', () => {
      expect(toSafeExternalUrl('http://127.0.0.1:8080')).toBe('http://127.0.0.1:8080');
    });
  });

  describe('normalizes IPFS URLs', () => {
    it('converts ipfs:// URLs to HTTPS gateway URLs', () => {
      expect(toSafeExternalUrl('ipfs://QmXxQQ...')).toBe('https://ipfs.io/ipfs/QmXxQQ...');
      expect(toSafeExternalUrl('ipfs://bafyreibzzzzzzzzzz')).toBe(
        'https://ipfs.io/ipfs/bafyreibzzzzzzzzzz'
      );
    });

    it('preserves IPFS paths', () => {
      expect(toSafeExternalUrl('ipfs://QmXxQQ.../file.pdf')).toBe(
        'https://ipfs.io/ipfs/QmXxQQ.../file.pdf'
      );
    });

    it('handles mixed-case ipfs:// protocol', () => {
      expect(toSafeExternalUrl('IPFS://QmXxQQ...')).toBe('https://ipfs.io/ipfs/QmXxQQ...');
    });
  });

  describe('handles blob: URLs conditionally', () => {
    it('blocks blob: URLs by default', () => {
      expect(toSafeExternalUrl('blob:https://example.com/uuid')).toBeNull();
    });

    it('allows blob: URLs when allowBlob is true', () => {
      const blobUrl = 'blob:https://example.com/f26a3f85-fb2b-11ea-adc1-0242ac120002';
      expect(toSafeExternalUrl(blobUrl, { allowBlob: true })).toBe(blobUrl);
    });
  });

  describe('handles edge cases', () => {
    it('returns null for null/undefined/empty inputs', () => {
      expect(toSafeExternalUrl(null)).toBeNull();
      expect(toSafeExternalUrl(undefined)).toBeNull();
      expect(toSafeExternalUrl('')).toBeNull();
      expect(toSafeExternalUrl('   ')).toBeNull();
    });

    it('trims whitespace from valid URLs', () => {
      expect(toSafeExternalUrl('  https://example.com  ')).toBe('https://example.com');
    });

    it('rejects non-HTTPS URLs', () => {
      expect(toSafeExternalUrl('http://insecure.site')).toBeNull();
      expect(toSafeExternalUrl('ftp://files.example.com')).toBeNull();
      expect(toSafeExternalUrl('/relative/path')).toBeNull();
    });

    it('rejects malformed URLs', () => {
      expect(toSafeExternalUrl('not-a-url')).toBeNull();
      expect(toSafeExternalUrl('example.com')).toBeNull();
    });
  });

  describe('isSafeExternalUrl helper', () => {
    it('returns true for safe URLs', () => {
      expect(isSafeExternalUrl('https://github.com/stellar/soroban')).toBe(true);
      expect(isSafeExternalUrl('http://localhost:3000')).toBe(true);
    });

    it('returns false for unsafe URLs', () => {
      expect(isSafeExternalUrl('javascript:alert(1)')).toBe(false);
      expect(isSafeExternalUrl('data:text/html,<script>alert(1)</script>')).toBe(false);
    });

    it('respects allowBlob option', () => {
      const blobUrl = 'blob:https://example.com/uuid';
      expect(isSafeExternalUrl(blobUrl)).toBe(false);
      expect(isSafeExternalUrl(blobUrl, { allowBlob: true })).toBe(true);
    });
  });
});
