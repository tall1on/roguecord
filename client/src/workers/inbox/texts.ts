import type { TextNode } from '../../utils/messageText';
import { post } from './state';

// People of different servers have no names or channels in common, so these stay as they were written.
const literal = (node: TextNode): TextNode => {
  switch (node.type) {
    case 'user': return { type: 'text', text: `<@${node.id}>` };
    case 'role': return { type: 'text', text: `<@&${node.id}>` };
    case 'channel': return { type: 'text', text: `<#${node.id}>` };
    case 'everyone': return { type: 'text', text: `@${node.name}` };
    case 'list': return { ...node, items: node.items.map(item => item.map(literal)) };
    case 'link': return node.label ? { ...node, label: node.label.map(literal) } : node;
    default: return 'children' in node ? { ...node, children: node.children.map(literal) } : node;
  }
};

const loadRenderer = () => Promise.all([import('../../utils/messageHtml'), import('../../utils/messageText'), import('../../../../server/src/plainText')]);

/** The markup and a short plain form of texts, so that the page does not parse them. */
export async function renderTexts(items: { key: string; text: string }[]) {
  const [{ renderNodes }, { readMessageText }, { plainTextOf }] = await loadRenderer();
  const nobody = { users: new Map(), roles: new Map(), channels: new Map() };
  post('texts', items.map(({ key, text }) => {
    const nodes = readMessageText(text).map(literal);
    return { key, text, html: renderNodes(nodes), plain: plainTextOf(nodes, nobody, { preview: true }) };
  }));
}
