import type { SessionUser } from '$lib/server/auth';

declare global {
  namespace App {
    interface Locals {
      user: SessionUser | null;
    }
  }

  /** Injected by Vite `define` from package.json — the running app version. */
  const __APP_VERSION__: string;
}

/** Vite `?raw` imports (e.g. the CHANGELOG markdown bundled into the build). */
declare module '*?raw' {
  const content: string;
  export default content;
}

export {};
