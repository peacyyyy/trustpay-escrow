import { describe, expect, it } from 'vitest';
import { buildProjectsQuery } from './api';

describe('buildProjectsQuery', () => {
  it('forwards search, category, status, token and sort as query params', () => {
    const params = new URLSearchParams(
      buildProjectsQuery(2, 6, { q: 'Soroban', category: 'Development', status: 'open', token: 'EURC', sort: 'newest' }),
    );
    expect(params.get('page')).toBe('2');
    expect(params.get('limit')).toBe('6');
    expect(params.get('q')).toBe('Soroban');
    expect(params.get('category')).toBe('Development');
    expect(params.get('status')).toBe('open');
    expect(params.get('token')).toBe('EURC');
    expect(params.get('sort')).toBe('newest');
  });

  it('omits empty values and the "All" placeholder', () => {
    const params = new URLSearchParams(buildProjectsQuery(1, 10, { q: '  ', category: 'All', token: 'All' }));
    expect(Array.from(params.keys())).toEqual(['page', 'limit']);
  });

  it('merges extra params such as client_address', () => {
    const params = new URLSearchParams(buildProjectsQuery(1, 10, { token: 'USDC' }, { client_address: 'GABC' }));
    expect(params.get('client_address')).toBe('GABC');
    expect(params.get('token')).toBe('USDC');
  });
});
