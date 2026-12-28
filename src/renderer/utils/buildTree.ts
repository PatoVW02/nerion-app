import { DiskEntry } from '../types'
import { isCleanable } from './cleanable'
import { normalizeUiPath } from './path'

export interface TreeNode {
  label: string        // compressed segment(s), e.g. "Desktop/project" or "node_modules"
  path: string         // full absolute path
  isCleanable: boolean
  entry: DiskEntry | undefined
  children: TreeNode[]
  totalKB: number
}

function displaySegment(segment: string): string {
  if (segment === '.Trash') return 'Trash'
  return segment
}

// Build a compressed trie of cleanable directories from a flat list of DiskEntries.
// Non-cleanable single-child intermediate nodes are collapsed into a combined label.
// selectablePaths: additional paths that should be treated as selectable (e.g. children of cleanable dirs).
export function buildCleanableTree(
  entries: DiskEntry[],
  rootPath: string,
  selectablePaths?: Set<string>
): TreeNode[] {
  // Normalize root: '' for '/', otherwise no trailing slash
  const normalizedRoot = normalizeUiPath(rootPath)
  const root = normalizedRoot === '/' ? '' : normalizedRoot.replace(/\/$/, '')

  if (!selectablePaths?.size && !entries.some(isCleanable)) return []

  // Build a minimal trie: node = { children: Map<segment, node>, entry }
  interface TrieNode {
    children: Map<string, TrieNode>
    entry: DiskEntry | undefined
    path: string
  }

  const trieRoot: TrieNode = { children: new Map(), entry: undefined, path: root || '/' }

  for (const entry of entries) {
    const entryPath = normalizeUiPath(entry.path)
    const underRoot = root !== '' && entryPath.startsWith(root + '/')
    const rel = underRoot
      ? entryPath.slice(root.length + 1)
      : entryPath.startsWith('/')
      ? entryPath.slice(1)   // absolute path outside root — build from filesystem root
      : entryPath
    const segments = rel.split('/').filter(Boolean)

    let cur = trieRoot
    // For entries outside rootPath, curPath must start from '' (filesystem root) so that
    // '/Users/patricio/Downloads/foo' assembles as '/Users', '/Users/patricio', ... etc.
    // rather than '/rootPath/Users/patricio/Downloads/foo'.
    let curPath = underRoot ? root : ''
    for (const seg of segments) {
      curPath = !curPath && /^[a-z]:$/i.test(seg) ? seg : curPath + '/' + seg
      if (!cur.children.has(seg)) {
        cur.children.set(seg, {
          children: new Map(),
          entry: undefined,
          path: curPath
        })
      }
      cur = cur.children.get(seg)!
    }
    cur.entry = entry
  }

  // Convert trie to TreeNode[], compressing single-child non-cleanable chains
  function convert(node: TrieNode, label: string): TreeNode {
    const entryIsCleanable = node.entry
      ? (isCleanable(node.entry) || (selectablePaths?.has(node.entry.path) ?? false))
      : false
    const selfKB = node.entry?.sizeKB ?? 0
    // Read each label with its child. Searching the entire sibling list for
    // every label was quadratic for wide cache and log directories.
    const children = Array.from(node.children, ([segment, child]) => convert(child, segment))

    // Sort children by totalKB desc
    children.sort((a, b) => b.totalKB - a.totalKB)

    // A selectable folder includes its entire contents, even when only some
    // children are listed. Only synthetic groups sum the visible rows.
    const totalKB = entryIsCleanable ? selfKB : children.reduce((sum, child) => sum + child.totalKB, 0)

    return {
      label: displaySegment(label),
      // Real entries retain their native path for selection and filesystem IPC.
      // Synthetic intermediate nodes use the normalized UI path built by the trie.
      path: node.entry?.path ?? node.path,
      isCleanable: entryIsCleanable,
      entry: node.entry,
      children,
      totalKB
    }
  }

  // Start from root's children, compress single-child non-cleanable intermediate nodes
  function compress(node: TreeNode): TreeNode {
    // Recursively compress children first
    node.children = node.children.map(compress)

    // If this node is not cleanable, has exactly 1 child that is also not cleanable,
    // and has no entry of its own that we're showing as a row → collapse into child
    if (
      !node.isCleanable &&
      node.children.length === 1 &&
      !node.children[0].isCleanable
    ) {
      const child = node.children[0]
      return {
        ...child,
        label: node.label ? `${node.label}/${child.label}` : child.label
      }
    }
    return node
  }

  const rootChildren = [...trieRoot.children.entries()].map(([seg, child]) => {
    const raw = convert(child, seg)
    return compress(raw)
  })

  // Only keep nodes that ARE cleanable or HAVE cleanable descendants
  function hasCleanable(n: TreeNode): boolean {
    if (n.isCleanable) return true
    return n.children.some(hasCleanable)
  }

  return rootChildren
    .filter(hasCleanable)
    .sort((a, b) => b.totalKB - a.totalKB)
}
