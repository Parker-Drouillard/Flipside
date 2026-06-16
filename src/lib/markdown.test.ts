import { describe, it, expect } from 'vitest';
import { renderMarkdown } from './markdown';

describe('renderMarkdown', () => {
  it('renders headings by level', () => {
    expect(renderMarkdown('# Title')).toContain('<h1>Title</h1>');
    expect(renderMarkdown('## Sub')).toContain('<h2>Sub</h2>');
    expect(renderMarkdown('### Deep')).toContain('<h3>Deep</h3>');
  });

  it('renders bullet lists', () => {
    const html = renderMarkdown('- one\n- two');
    expect(html).toContain('<ul>');
    expect(html).toContain('<li>one</li>');
    expect(html).toContain('<li>two</li>');
    expect(html).toContain('</ul>');
  });

  it('renders bold and http(s) links (opening in a new tab)', () => {
    expect(renderMarkdown('**hi**')).toContain('<strong>hi</strong>');
    const link = renderMarkdown('see [docs](https://example.com)');
    expect(link).toContain('<a href="https://example.com" target="_blank" rel="noopener noreferrer">docs</a>');
  });

  it('wraps prose in paragraphs', () => {
    expect(renderMarkdown('hello world')).toContain('<p>hello world</p>');
  });

  it('escapes raw HTML to prevent injection', () => {
    const html = renderMarkdown('<script>alert(1)</script>');
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;');
  });

  it('does not linkify non-http schemes', () => {
    expect(renderMarkdown('[x](javascript:alert(1))')).not.toContain('<a href');
  });
});
