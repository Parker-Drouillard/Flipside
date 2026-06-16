import { describe, it, expect, vi, afterEach } from 'vitest';
import { NdAdminClient } from './nd-admin';

afterEach(() => vi.unstubAllGlobals());

function mockNd(handlers: Record<string, (init?: any) => any>) {
  const calls: { url: string; init?: any }[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: any) => {
    calls.push({ url, init });
    const key = Object.keys(handlers).find((k) => url.includes(k));
    if (!key) return new Response('not found', { status: 404 });
    const out = handlers[key](init);
    return out instanceof Response ? out : new Response(JSON.stringify(out), { status: 200 });
  }));
  return calls;
}

describe('NdAdminClient', () => {
  it('logs in once and reuses the JWT', async () => {
    const calls = mockNd({
      '/auth/login': () => ({ id: 'admin-id', token: 'jwt-1', isAdmin: true }),
      '/api/library': () => []
    });
    const c = new NdAdminClient('http://nav:4533', 'admin', 'pw');
    await c.listLibraries();
    await c.listLibraries();
    expect(calls.filter((x) => x.url.includes('/auth/login')).length).toBe(1);
    const apiCall = calls.find((x) => x.url.includes('/api/library'))!;
    expect(apiCall.init.headers['x-nd-authorization']).toBe('Bearer jwt-1');
  });

  it('creates a user and returns its id', async () => {
    mockNd({
      '/auth/login': () => ({ token: 'jwt', isAdmin: true }),
      '/api/user': (init) => {
        const body = JSON.parse(init.body);
        expect(body.userName).toBe('alice');
        expect(body.isAdmin).toBe(false);
        expect(typeof body.password).toBe('string');
        return { id: 'nd-user-1', userName: 'alice' };
      }
    });
    const c = new NdAdminClient('http://nav:4533', 'admin', 'pw');
    const u = await c.createUser('alice', 'machine-pw');
    expect(u.id).toBe('nd-user-1');
  });

  it('creates a library and assigns user libraries', async () => {
    mockNd({
      '/auth/login': () => ({ token: 'jwt', isAdmin: true }),
      '/api/user/nd-user-1/library': (init) => {
        expect(JSON.parse(init.body)).toEqual({ libraryIds: [5, 2] });
        return [{ id: 5 }, { id: 2 }];
      },
      '/api/library': (init) => {
        if (init?.method === 'POST') {
          expect(JSON.parse(init.body)).toMatchObject({ name: 'alice', path: '/music/users/alice' });
          return { id: 5, name: 'alice', path: '/music/users/alice' };
        }
        return [{ id: 1, name: 'Music Library', path: '/music' }];
      }
    });
    const c = new NdAdminClient('http://nav:4533', 'admin', 'pw');
    const lib = await c.createLibrary('alice', '/music/users/alice');
    expect(lib.id).toBe(5);
    await c.setUserLibraries('nd-user-1', [5, 2]);
  });

  it('re-logs-in once on a 401 and retries the request', async () => {
    let apiHits = 0;
    mockNd({
      '/auth/login': () => ({ token: `jwt-${++apiHits}`, isAdmin: true }),
      '/api/library': () => (apiHits < 2 ? new Response('expired', { status: 401 }) : [])
    });
    const c = new NdAdminClient('http://nav:4533', 'admin', 'pw');
    await expect(c.listLibraries()).resolves.toEqual([]);
  });

  it('deletes a user (rollback path)', async () => {
    const calls = mockNd({
      '/auth/login': () => ({ token: 'jwt', isAdmin: true }),
      '/api/user/nd-user-9': () => ({ id: 'nd-user-9' })
    });
    const c = new NdAdminClient('http://nav:4533', 'admin', 'pw');
    await c.deleteUser('nd-user-9');
    expect(calls.find((x) => x.url.includes('/api/user/nd-user-9'))!.init.method).toBe('DELETE');
  });
});
