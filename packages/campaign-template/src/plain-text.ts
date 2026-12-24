/**
 * Turns a campaign's Markdown body into plain text, for senders that take text
 * only (notification-service escapes and frames it). Belongs to
 * `@aggregator-dpg/campaign-template`; kept in its own subpath so callers that
 * only validate do not load Markdown.
 */
import { marked, type Token, type Tokens } from 'marked';

/** Bullet written in place of an unordered list marker. */
const BULLET = '•';

/** Indent per nesting level of a list inside a list item. */
const NESTED_INDENT = '  ';

/**
 * Removes Markdown syntax and keeps the words, paragraphs and line breaks.
 *
 * Unordered list markers become `•`, ordered items keep their number, links
 * become `text (url)`, and HTML in the source stays as written. Run it on the
 * template before substituting values, so a participant's name is never read
 * as Markdown.
 */
export function toPlainText(markdown: string): string {
  return blocks(marked.lexer(markdown));
}

function blocks(tokens: readonly Token[]): string {
  return tokens
    .map((token) => block(token))
    .filter((text) => text !== '')
    .join('\n\n');
}

function block(token: Token): string {
  switch (token.type) {
    case 'space':
    case 'hr':
    case 'def':
      return '';
    case 'heading':
    case 'paragraph':
      return inline(token.tokens ?? []);
    case 'text':
      // A list item's text holds its inline tokens; a bare text token has none.
      return token.tokens ? inline(token.tokens) : token.text;
    case 'blockquote':
      return blocks(token.tokens ?? []);
    case 'code':
    case 'html':
      return token.text;
    case 'list':
      return list(token);
    case 'table':
      return table(token);
    default:
      return token.raw;
  }
}

function list(token: Tokens.List | Tokens.Generic): string {
  const items: readonly Tokens.ListItem[] = token.items;
  const start = typeof token.start === 'number' ? token.start : 1;
  return items
    .map((item, index) => {
      const marker = token.ordered ? `${start + index}.` : BULLET;
      // Tight items hold one line of text; loose ones hold paragraphs.
      const body = item.tokens
        .map((child) => block(child))
        .filter((text) => text !== '')
        .join('\n')
        .replaceAll('\n', `\n${NESTED_INDENT}`);
      return `${marker} ${body}`;
    })
    .join('\n');
}

function table(token: Tokens.Table | Tokens.Generic): string {
  const rows: readonly (readonly Tokens.TableCell[])[] = [token.header, ...token.rows];
  return rows.map((cells) => cells.map((cell) => inline(cell.tokens)).join(' | ')).join('\n');
}

function inline(tokens: readonly Token[]): string {
  return tokens.map((token) => inlineToken(token)).join('');
}

function inlineToken(token: Token): string {
  switch (token.type) {
    case 'text':
      return token.tokens ? inline(token.tokens) : token.text;
    case 'strong':
    case 'em':
    case 'del':
      return inline(token.tokens ?? []);
    case 'codespan':
    case 'escape':
    case 'html':
      return token.text;
    case 'br':
      return '\n';
    case 'link':
    case 'image':
      return link(inline(token.tokens ?? []), token.href);
    default:
      return token.raw;
  }
}

/** A bare URL or address is written once, not as `url (url)`. */
function link(text: string, href: string): string {
  return text === href || `mailto:${text}` === href ? text : `${text} (${href})`;
}
