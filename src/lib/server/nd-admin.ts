/**
 * Client for Navidrome's NATIVE admin API (internal, version-pinned — see
 * docs/navidrome-api-reference.md). Used exclusively for provisioning.
 */
export interface NdUser { id: string; userName: string; }
export interface NdLibrary { id: number; name: string; path: string; }

export class NdAdminClient {
  private token: string | null = null;

  constructor(
    private baseUrl: string,
    private adminUser: string,
    private adminPass: string
  ) {}

  private async login(): Promise<void> {
    const res = await fetch(`${this.baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: this.adminUser, password: this.adminPass })
    });
    if (!res.ok) throw new Error(`Navidrome admin login failed (HTTP ${res.status})`);
    const body = await res.json();
    if (!body.token) throw new Error('Navidrome admin login returned no token');
    this.token = body.token;
  }

  private async call(method: string, path: string, body?: unknown, retried = false): Promise<any> {
    if (!this.token) await this.login();
    const res = await fetch(`${this.baseUrl}${path}`, {
      method,
      headers: {
        'x-nd-authorization': `Bearer ${this.token}`,
        ...(body !== undefined ? { 'content-type': 'application/json' } : {})
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {})
    });
    if (res.status === 401 && !retried) {
      this.token = null;
      return this.call(method, path, body, true);
    }
    if (!res.ok) {
      const detail = await res.text().then((t) => t.slice(0, 300)).catch(() => '');
      throw new Error(`Navidrome admin API ${method} ${path} failed (HTTP ${res.status})${detail ? `: ${detail}` : ''}`);
    }
    // Adopt refreshed token when present.
    const fresh = res.headers.get('x-nd-authorization');
    if (fresh?.startsWith('Bearer ')) this.token = fresh.slice(7);
    const text = await res.text();
    return text ? JSON.parse(text) : null;
  }

  async createUser(userName: string, password: string): Promise<NdUser> {
    return this.call('POST', '/api/user', { userName, name: userName, isAdmin: false, password });
  }

  async deleteUser(id: string): Promise<void> {
    await this.call('DELETE', `/api/user/${id}`);
  }

  async listLibraries(): Promise<NdLibrary[]> {
    return (await this.call('GET', '/api/library')) ?? [];
  }

  async createLibrary(name: string, path: string): Promise<NdLibrary> {
    return this.call('POST', '/api/library', { name, path });
  }

  async deleteLibrary(id: number): Promise<void> {
    await this.call('DELETE', `/api/library/${id}`);
  }

  async setUserLibraries(ndUserId: string, libraryIds: number[]): Promise<void> {
    await this.call('PUT', `/api/user/${ndUserId}/library`, { libraryIds });
  }
}

/** App-wide instance from env (ND_ADMIN_USER / ND_ADMIN_PASS / NAVIDROME_URL). */
export function ndAdmin(): NdAdminClient {
  const user = process.env.ND_ADMIN_USER;
  const pass = process.env.ND_ADMIN_PASS;
  if (!user || !pass) throw new Error('ND_ADMIN_USER and ND_ADMIN_PASS must be set');
  return new NdAdminClient(process.env.NAVIDROME_URL ?? 'http://localhost:4533', user, pass);
}
