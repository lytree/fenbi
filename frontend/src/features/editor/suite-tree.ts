import type {PaperSetInfo} from '../../types'

/** 套卷树节点：父套卷可以同时挂试卷和子套卷，层级不限。 */
export interface SetNode {
  set: PaperSetInfo
  depth: number
  children: SetNode[]
  parent: SetNode | null
}

/**
 * 由扁平列表建套卷树：只在用的组参与，按数组次序保留同级顺序。
 * 父级缺失（被归档 / 被删）的组当顶层处理，避免整棵子树消失。
 */
export function setTree(sets: PaperSetInfo[], includeArchived = false): SetNode[] {
  const nodes = new Map<number, SetNode>()
  sets.forEach((set) => {
    nodes.set(set.id, { set, depth: 0, children: [], parent: null })
  })
  const roots: SetNode[] = []
  sets.forEach((set) => {
    const node = nodes.get(set.id)!
    const parent = set.parentId && set.parentId !== set.id ? nodes.get(set.parentId) : undefined
    if (parent && !createsCycle(nodes, parent, set)) {
      node.parent = parent
      parent.children.push(node)
    } else {
      roots.push(node)
    }
  })
  // 归档的父套卷整棵子树一起收起；恢复父套卷时子套卷原样回来
  const prune = (list: SetNode[]): SetNode[] => list
    .filter((node) => includeArchived || !node.set.archived)
    .map((node) => {
      node.children = prune(node.children)
      return node
    })
  const visible = prune(roots)
  const assignDepth = (list: SetNode[], depth: number) => {
    list.forEach((node) => {
      node.depth = depth
      assignDepth(node.children, depth + 1)
    })
  }
  assignDepth(visible, 0)
  return visible
}

/** 沿父链往上走：父级会不会绕回子节点自己（脏数据兜底，服务端也会拒绝成环） */
function createsCycle(nodes: Map<number, SetNode>, parent: SetNode, child: PaperSetInfo): boolean {
  let cursor: SetNode | null = parent
  const seen = new Set<number>([child.id])
  while (cursor) {
    if (!seen.add(cursor.set.id)) return true
    const nextId: number | undefined = cursor.set.parentId
    cursor = nextId ? nodes.get(nextId) ?? null : null
  }
  return false
}
