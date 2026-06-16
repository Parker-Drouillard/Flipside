import type { RequestHandler } from './$types';
import { getTusServer } from '$lib/server/tus';

// Forward every tus method to @tus/server's Web handler. Auth, quota, and filing
// are enforced inside the server's hooks (see src/lib/server/tus.ts). The rest
// parameter matches both the base path (POST create) and /:id (PATCH/HEAD/DELETE).
const handle: RequestHandler = ({ request }) => getTusServer().handleWeb(request);

export const POST = handle;
export const PATCH = handle;
export const HEAD = handle;
export const OPTIONS = handle;
export const DELETE = handle;
export const GET = handle;
