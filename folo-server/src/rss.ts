import { parseDocument } from 'htmlparser2';
import type { AnyNode, Element } from 'domhandler';

export interface ParsedFeed {
  title: string;
  description?: string;
  siteUrl?: string;
  image?: string;
  language?: string;
  items: ParsedItem[];
}

export interface ParsedItem {
  guid: string;
  title: string;
  description?: string;
  content?: string;
  summary?: string;
  author?: string;
  url?: string;
  publishedAt: string;
  categories?: string[];
  attachments?: Array<{ url: string; mime_type?: string; title?: string }>;
  media?: Array<{ url: string; type: 'photo' | 'video'; preview_image_url?: string }>;
}

// htmlparser2 with xmlMode parses RSS/Atom reliably without extra deps.
function parseXml(xml: string): Element | null {
  const doc = parseDocument(xml, {
    xmlMode: true,
    decodeEntities: true,
    lowerCaseTags: true,
    lowerCaseAttributeNames: true,
  });
  return doc.children.find((n): n is Element => n.type === 'tag') ?? null;
}

function children(node: Element | null, name: string): Element[] {
  if (!node) {
    return [];
  }
  return node.children.filter((n): n is Element => n.type === 'tag' && n.name === name);
}

function first(node: Element | null, name: string): Element | undefined {
  return children(node, name)[0];
}

function text(node: Element | undefined | null): string {
  if (!node) {
    return '';
  }
  const collect = (nodes: AnyNode[]): string =>
    nodes
      .map((n) => {
        const node = n as { type: string; data?: string; nodeValue?: string; children?: AnyNode[] };
        // Text nodes carry their string in `data` (nodeValue is a getter alias).
        if (node.type === 'text') {
          return node.data ?? node.nodeValue ?? '';
        }
        // CDATA and tag nodes carry their string in `children` (htmlparser2 does
        // NOT expose `nodeValue`/`data` on a CDATA node itself), so recurse.
        if (Array.isArray(node.children) && node.children.length > 0) {
          return collect(node.children);
        }
        return '';
      })
      .join('');
  return collect(node.children).trim();
}

function textOf(parent: Element | null | undefined, name: string): string {
  return text(first(parent ?? null, name));
}

function attr(node: Element | undefined | null, name: string): string {
  return node?.attribs?.[name] ?? '';
}

function decodeEntities(s: string): string {
  return s
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&amp;', '&');
}

function toDate(s: string): string {
  if (!s) {
    return new Date().toISOString();
  }
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
}

export function parseFeed(xml: string): ParsedFeed {
  const root = parseXml(xml);
  if (!root) {
    throw new Error('Empty feed');
  }

  // Atom
  if (root.name === 'feed') {
    const items = children(root, 'entry').map((entry): ParsedItem => {
      const id = textOf(entry, 'id');
      const linkEl = children(entry, 'link').find((l) => !attr(l, 'rel') || attr(l, 'rel') === 'alternate');
      const url = attr(linkEl, 'href') || text(linkEl);
      const content =
        textOf(entry, 'content') ||
        textOf(entry, 'summary') ||
        '';
      const summary = textOf(entry, 'summary') || undefined;
      const published = textOf(entry, 'published') || textOf(entry, 'updated');
      const author = textOf(first(entry, 'author'), 'name');
      const categories = children(entry, 'category')
        .map((c) => attr(c, 'term') || text(c))
        .filter(Boolean);
      return {
        guid: id || url,
        title: textOf(entry, 'title'),
        description: summary || content,
        content,
        summary,
        author: author || undefined,
        url,
        publishedAt: toDate(published),
        categories: categories.length ? categories : undefined,
      };
    });
    return {
      title: textOf(root, 'title'),
      description: textOf(root, 'subtitle') || undefined,
      siteUrl: attr(children(root, 'link').find((l) => !attr(l, 'rel') || attr(l, 'rel') === 'alternate'), 'href') || undefined,
      language: textOf(root, 'language') || undefined,
      items,
    };
  }

  // RSS 2.0 / RDF
  const channel = root.name === 'rss' ? (first(root, 'channel') ?? null) : root;
  const items = children(root, 'item')
    .concat(channel ? children(channel, 'item') : [])
    .map((item): ParsedItem => {
      const guid = textOf(item, 'guid') || textOf(item, 'link') || textOf(item, 'title');
      const contentEncoded = first(item, 'encoded'); // content:encoded
      const description = textOf(item, 'description');
      const content = contentEncoded ? text(contentEncoded) : description;
      const url = textOf(item, 'link');
      const enclosure = first(item, 'enclosure');
      const attachments: ParsedItem['attachments'] = [];
      if (enclosure && attr(enclosure, 'url')) {
        attachments.push({
          url: attr(enclosure, 'url'),
          mime_type: attr(enclosure, 'type') || undefined,
          title: attr(enclosure, 'title') || undefined,
        });
      }
      for (const enc of children(item, 'enclosure')) {
        if (enc === enclosure) {
          continue;
        }
        if (attr(enc, 'url')) {
          attachments.push({
            url: attr(enc, 'url'),
            mime_type: attr(enc, 'type') || undefined,
            title: attr(enc, 'title') || undefined,
          });
        }
      }
      const categories = children(item, 'category').map((c) => text(c) || attr(c, 'text')).filter(Boolean);
      const media: ParsedItem['media'] = [];
      for (const g of children(item, 'group').concat(children(item, 'thumbnail'))) {
        for (const c of children(g, 'content').concat(children(g, 'thumbnail'))) {
          const murl = attr(c, 'url');
          if (murl) {
            media.push({
              url: murl,
              type: (attr(c, 'medium') === 'video' || attr(c, 'type').startsWith('video') ? 'video' : 'photo'),
              preview_image_url: attr(c, 'url') || undefined,
            });
          }
        }
      }
      return {
        guid: guid || content.slice(0, 64),
        title: decodeEntities(textOf(item, 'title')),
        description: description || undefined,
        content: content || undefined,
        url: url || undefined,
        publishedAt: toDate(textOf(item, 'pubDate') || textOf(item, 'date')),
        author: textOf(item, 'author') || text(first(item, 'creator')) || undefined,
        categories: categories.length ? categories : undefined,
        attachments: attachments.length ? attachments : undefined,
        media: media.length ? media : undefined,
      };
    });

  return {
    title: decodeEntities(textOf(channel, 'title') || textOf(root, 'title')),
    description: textOf(channel, 'description') || undefined,
    siteUrl: textOf(channel, 'link') || undefined,
    image: text(first(first(channel, 'image') ?? null, 'url') ?? null) || undefined,
    language: textOf(channel, 'language') || undefined,
    items,
  };
}
