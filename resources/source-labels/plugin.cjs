/* oneroof source labels: a Vite plugin, used only while oneroof previews a project.
 *
 * It adds data-oneroof-source="src/App.jsx:42" to every HTML-like tag in JSX
 * (<div>, <button>, <h1>…), so Point and change knows exactly which file and
 * line made the thing the person circled. Only the dev server sees it: nothing
 * in the project is changed, and builds for going online never include it.
 */
'use strict'
const path = require('path')
const { parse } = require('./babel-parser.cjs')

const SKIP_KEYS = new Set([
  'loc',
  'start',
  'end',
  'extra',
  'leadingComments',
  'trailingComments',
  'innerComments'
])

function walk(node, visit) {
  if (!node || typeof node.type !== 'string') return
  visit(node)
  for (const key of Object.keys(node)) {
    if (SKIP_KEYS.has(key)) continue
    const v = node[key]
    if (Array.isArray(v)) {
      for (const child of v) if (child && typeof child === 'object') walk(child, visit)
    } else if (v && typeof v === 'object') {
      walk(v, visit)
    }
  }
}

function label(code, rel, typescript) {
  let ast
  try {
    ast = parse(code, {
      sourceType: 'module',
      errorRecovery: true,
      plugins: typescript ? ['jsx', 'typescript'] : ['jsx']
    })
  } catch {
    return null // something we can't read: leave the file exactly as it is
  }
  const at = []
  walk(ast.program, (n) => {
    if (n.type !== 'JSXOpeningElement' || n.name.type !== 'JSXIdentifier') return
    if (!/^[a-z]/.test(n.name.name)) return // components: their own tags get labels instead
    const has = n.attributes.some(
      (a) => a.type === 'JSXAttribute' && a.name && a.name.name === 'data-oneroof-source'
    )
    if (!has) at.push({ pos: n.name.end, line: n.loc.start.line })
  })
  if (!at.length) return null
  at.sort((a, b) => b.pos - a.pos)
  let out = code
  for (const { pos, line } of at) {
    out = out.slice(0, pos) + ` data-oneroof-source="${rel}:${line}"` + out.slice(pos)
  }
  return out
}

module.exports = function oneroofSourceLabels(options) {
  const root = path.resolve(options && options.root ? options.root : process.cwd())
  return {
    name: 'oneroof-source-labels',
    enforce: 'pre', // before the JSX is turned into JavaScript
    apply: 'serve', // never in a build
    transform(code, id) {
      const file = id.split('?')[0]
      const ts = /\.tsx$/.test(file)
      if (!ts && !/\.jsx$/.test(file) && !(/\.js$/.test(file) && /<[a-z]/.test(code))) return null
      if (/[\\/]node_modules[\\/]/.test(file)) return null
      const rel = path.relative(root, file).split(path.sep).join('/')
      if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null
      const out = label(code, rel.replace(/"/g, ''), ts)
      // Lines stay where they were (only words are added inside them)
      return out ? { code: out, map: null } : null
    }
  }
}

module.exports.label = label
