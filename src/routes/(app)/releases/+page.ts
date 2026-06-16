import type { PageLoad } from './$types';
import changelog from '../../../../CHANGELOG.md?raw';
import { renderMarkdown } from '$lib/markdown';

// The CHANGELOG is bundled into the build at compile time and rendered to safe
// HTML; the version shown in the account menu links here.
export const load: PageLoad = () => ({
  version: __APP_VERSION__,
  html: renderMarkdown(changelog)
});
