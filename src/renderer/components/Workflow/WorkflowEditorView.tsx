import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowLeft, Boxes, ChevronRight, CopyPlus, FileDown, FileUp, Keyboard, MousePointer2,
  PanelRight, Play, Plus, Redo2, Save, SquareDashedMousePointer, Trash2, Undo2, Ungroup, X
} from 'lucide-react'
import type { WorkflowNode, WorkflowNodeType, WorkflowTemplate } from '@shared/types'
import {
  copyItems, deleteItems, graphCards, graphPath, groupItems, moveItems, openGraph, outputFields,
  pasteItems, saveGraph, ungroupItems, type GraphDocument, type GraphFragment, type Outlet, type Position
} from '@shared/workflow-graph'
import { useAppStore } from '../../store/useAppStore'
import { useAndroidBackHandler } from '../../utils/back-navigation'
import { useAndroidPhoneLayout } from '../../utils/android-layout'
import { AnchoredPopover } from '../ui/AnchoredPopover'
import { GraphCanvas, type CanvasHandle } from './GraphCanvas'
import { GraphInspector, Simulation } from './GraphInspector'
import { Tool, cardHeight, cardWidth, nodeStyles, nodeTypes } from './graph-ui'
import './workflow.css'

interface Snapshot {
  doc: GraphDocument
  scope?: string
  selection: string[]
}

type Panel = 'properties' | 'simulation' | 'keys'

export function WorkflowEditorView() {
  const settings = useAppStore((s) => s.settings)!
  const editingId = useAppStore((s) => s.editingWorkflowId)
  const updateSettings = useAppStore((s) => s.updateSettings)
  const close = useAppStore((s) => s.closeWorkflowEditor)
  const showToast = useAppStore((s) => s.showToast)
  const zh = settings.locale === 'zh_CN'
  const phone = useAndroidPhoneLayout()
  const mod = window.aritsia.platform === 'darwin' ? '⌘' : 'Ctrl'
  const [state, setState] = useState<Snapshot>(() => {
    const existing = settings.workflowTemplates?.find((wf) => wf.id === editingId)
    const now = Date.now()
    const doc = openGraph(existing ?? {
      id: 'wf_' + crypto.randomUUID(), name: zh ? '新工作流' : 'New workflow',
      description: '', category: '', systemPrompt: '', steps: [],
      controlMode: settings.controlMode, createdAt: now, updatedAt: now
    })
    return { doc, selection: [] }
  })
  const { doc, selection, scope } = state
  const [panel, setPanel] = useState<Panel | null>(() => window.innerWidth >= 1024 ? 'properties' : null)
  const [multi, setMulti] = useState(false)
  const [library, setLibrary] = useState(false)
  const [saving, setSaving] = useState(false)
  const [revision, setRevision] = useState(0)
  const history = useRef<{ past: Snapshot[]; future: Snapshot[] }>({ past: [], future: [] })
  const clipboard = useRef<GraphFragment | null>(null)
  const canvas = useRef<CanvasHandle>(null)
  const anchor = useRef<HTMLButtonElement>(null)
  const insertion = useRef<Position | null>(null)
  const file = useRef<HTMLInputElement>(null)
  const cards = useMemo(() => graphCards(doc, scope), [doc.nodes, doc.subgraphs, scope])
  const path = graphPath(doc, scope)
  const selected = selection.length === 1 ? cards.find((c) => c.item.id === selection[0])?.item : null

  const select = (ids: string[]) => setState((s) => ({ ...s, selection: ids }))
  function commit(next: GraphDocument, ids = selection, parent: string | null | undefined = scope) {
    const { past, future } = history.current
    past.push(state)
    if (past.length > 100) past.shift()
    future.length = 0
    setState({ doc: next, selection: ids, scope: parent ?? undefined })
  }

  function travel(redo: boolean) {
    const { past, future } = history.current
    const next = (redo ? future : past).pop()
    if (!next) return
    canvas.current?.cancel()
    const reverse = redo ? past : future
    reverse.push(state)
    setState(next)
  }

  function enter(id?: string) {
    setState({ doc, scope: id, selection: [] })
    setMulti(false)
  }

  const leave = () => {
    if (scope) enter(path.at(-1)!.parentId)
    else close()
  }

  useAndroidBackHandler(!phone, () => {
    if (canvas.current?.cancel()) return
    if (panel && window.innerWidth < 1024) setPanel(null)
    else leave()
  })
  useEffect(() => { if (phone) close() }, [phone, close])

  function togglePanel(next: Panel) {
    setPanel(panel === next ? null : next)
  }

  function openLibrary(point?: Position) {
    insertion.current = point ?? null
    setLibrary(true)
  }

  function add(type: WorkflowNodeType) {
    setLibrary(false)
    const id = crypto.randomUUID()
    const center = insertion.current ?? canvas.current!.center()
    const from = !insertion.current && selected && selected.type !== 'subgraph' ? selected : null
    const freeField = from && outputFields(from).find((field) => !from[field])
    const connect = type !== 'start' && from && freeField
    const pos = connect ? { x: from.x + 320, y: from.y } : { x: center.x - cardWidth / 2, y: center.y - 60 }
    if (connect) {
      const left = Math.min(...cards.map((card) => card.item.x))
      const columns = Math.max(2, Math.floor((canvas.current!.width() + 48) / 290))
      if (pos.x - left >= columns * 320) {
        pos.x = left
        pos.y = from.y + 240
      }
    }
    while (cards.some((card) => Math.abs(card.item.x - pos.x) < cardWidth + 20 &&
      pos.y < card.item.y + cardHeight(card) + 16 && pos.y + 168 > card.item.y)) pos.y += 184
    const count = doc.nodes.filter((n) => n.type === type).length
    const name = nodeStyles[type][zh ? 'zh' : 'en']
    const node: WorkflowNode = {
      id, type, ...pos, parentId: scope, title: count ? `${name} ${count + 1}` : name,
      ...(type === 'logic' ? { gate: 'AND', conditions: [{ id: crypto.randomUUID(), kind: 'output_success' }] } : {}),
      ...(type === 'loop' ? { maxIterations: 2 } : {})
    }
    const previous = connect ? doc.nodes.map((n) => n === from ? { ...n, [connect]: id } : n) : doc.nodes
    commit({ ...doc, nodes: [...previous, node] }, [id])
    if (panel) setPanel('properties')
    if (!insertion.current) requestAnimationFrame(() => canvas.current?.fit())
  }

  function group() {
    if (!selection.length) return
    const title = (zh ? '子图 ' : 'Subgraph ') + (doc.subgraphs.length + 1)
    const next = groupItems(doc, selection, title)
    commit(next, [next.subgraphs.at(-1)!.id])
  }

  function ungroup() {
    if (selected?.type !== 'subgraph') return
    const ids = [...doc.nodes, ...doc.subgraphs].filter((n) => n.parentId === selected.id).map((n) => n.id)
    commit(ungroupItems(doc, selected.id), ids)
    requestAnimationFrame(() => canvas.current?.fit())
  }

  function remove() {
    if (selection.length) commit(deleteItems(doc, selection), [])
  }

  function paste(source: GraphFragment) {
    const items = [...source.nodes, ...source.subgraphs]
    const center = canvas.current!.center()
    const base = items[0]
    const offset = { x: center.x - base.x - cardWidth / 2, y: center.y - base.y - 60 }
    while (cards.some((c) => Math.abs(c.item.x - base.x - offset.x) < 32 &&
      Math.abs(c.item.y - base.y - offset.y) < 32)) { offset.x += 40; offset.y += 40 }
    const next = pasteItems(doc, source, offset, scope)
    commit(next.doc, next.selection)
  }

  function connect({ node, field }: Outlet, id: string) {
    if (id === node.id || id === node[field]) return
    const nodes = doc.nodes.map((n) => n.id === node.id ? { ...n, [field]: id } : n)
    commit({ ...doc, nodes })
  }

  async function save(exit: boolean) {
    if (saving) return
    if (!doc.name.trim()) return showToast(zh ? '请填写工作流名称' : 'Enter a workflow name')
    const next = saveGraph(doc)
    const list = settings.workflowTemplates ?? []
    const workflowTemplates = list.some((wf) => wf.id === doc.id)
      ? list.map((wf) => wf.id === doc.id ? next : wf) : [next, ...list]
    setSaving(true)
    try {
      await updateSettings({ workflowTemplates })
      showToast((zh ? '工作流已保存 · ' : 'Workflow saved · ') + next.name)
      if (exit) close()
    } catch (err) {
      showToast(String(err))
    } finally {
      setSaving(false)
    }
  }

  function exportJson() {
    const json = JSON.stringify(saveGraph(doc), null, 2)
    const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }))
    const link = document.createElement('a')
    link.href = url
    link.download = (doc.name.replace(/[^\w\u4e00-\u9fa5-]+/g, '_') || 'workflow') + '.json'
    link.click()
    URL.revokeObjectURL(url)
  }

  async function importJson(e: React.ChangeEvent<HTMLInputElement>) {
    const source = e.target.files?.[0]
    if (!source) return
    e.target.value = ''
    try {
      const parsed = JSON.parse(await source.text()) as WorkflowTemplate
      if (typeof parsed.name !== 'string') throw new Error(zh ? '请选择单个工作流文件' : 'Choose a single workflow file')
      const imported = openGraph({ ...parsed, id: doc.id })
      commit(imported, [], null)
      setRevision((n) => n + 1)
    } catch (err) {
      showToast(String(err))
    }
  }

  const shortcuts = [
    [mod + ' + S', zh ? '保存并继续编辑' : 'Save without closing'],
    [mod + ' + Z / Y', zh ? '撤销 / 重做' : 'Undo / Redo'],
    [mod + ' + A', zh ? '全选当前层级' : 'Select this level'],
    [mod + ' + C / V', zh ? '复制 / 粘贴' : 'Copy / Paste'],
    [mod + ' + D', zh ? '创建副本' : 'Duplicate'],
    [mod + ' + G', zh ? '封装为子图' : 'Create subgraph'],
    [mod + ' + ⇧ + G', zh ? '解散子图' : 'Unpack subgraph'],
    [mod + ' + Enter', zh ? '模拟执行' : 'Simulate'],
    ['N', zh ? '添加节点' : 'Add node'],
    ['Delete', zh ? '删除所选' : 'Delete selection'],
    ['Space', zh ? '按住拖动画布' : 'Hold to pan'],
    ['Alt + − / +', zh ? '缩小 / 放大' : 'Zoom out / in'],
    ['.', zh ? '适应所选节点' : 'Fit selection'],
    ['Esc', zh ? '取消选择 / 返回上层' : 'Deselect / Up one level']
  ]

  useEffect(() => {
    const shortcuts = (e: KeyboardEvent) => {
      if (e.isComposing || e.defaultPrevented || library || document.querySelector('.ag-menu-panel')) return
      const key = e.key.toLowerCase()
      const ctrl = e.ctrlKey || e.metaKey
      if (ctrl && key === 's') {
        e.preventDefault()
        if (!e.repeat) void save(false)
        return
      }
      if ((e.target as Element).closest('input,textarea,[contenteditable]')) return
      if (ctrl && key === 'a') select(cards.map((c) => c.item.id))
      else if (ctrl && key === 'z') travel(e.shiftKey)
      else if (ctrl && key === 'y') travel(true)
      else if (ctrl && key === 'g') e.shiftKey ? ungroup() : group()
      else if (ctrl && key === 'c' && selection.length) clipboard.current = copyItems(doc, selection)
      else if (ctrl && key === 'v' && clipboard.current) paste(clipboard.current)
      else if (ctrl && key === 'd' && selection.length) paste(copyItems(doc, selection))
      else if (ctrl && key === 'enter') setPanel('simulation')
      else if (key === 'delete' || key === 'backspace') remove()
      else if (!ctrl && key === 'n') openLibrary()
      else if (key === '.') canvas.current!.fit(selection)
      else if (e.altKey && ['=', '+', '-'].includes(key)) canvas.current!.zoom(key === '-' ? 0.8 : 1.25)
      else if (key === 'escape') {
        if (canvas.current?.cancel()) return
        if (selection.length) select([])
        else if (scope) leave()
        else setPanel(null)
      } else return
      e.preventDefault()
    }
    window.addEventListener('keydown', shortcuts)
    return () => window.removeEventListener('keydown', shortcuts)
  })

  if (phone) return null
  const addLabel = zh ? '添加节点' : 'Add node'
  const panelTitle = panel === 'keys' ? (zh ? '快捷键' : 'Shortcuts')
    : panel === 'simulation' ? (zh ? '模拟执行' : 'Simulation')
    : selection.length ? (zh ? '节点属性' : 'Node properties') : (zh ? '工作流属性' : 'Workflow properties')

  return (
    <section className="wf-editor">
      <header className="wf-bar">
        <Tool icon={ArrowLeft} label={zh ? '返回扩展' : 'Back to extensions'} onClick={close} />
        <input
          className="md-field md-compact wf-title"
          aria-label={zh ? '工作流名称' : 'Workflow name'}
          value={doc.name}
          onChange={(e) => commit({ ...doc, name: e.target.value })}
        />
        <Tool icon={Undo2} label={zh ? '撤销' : 'Undo'} shortcut={mod + '+Z'} disabled={!history.current.past.length} onClick={() => travel(false)} />
        <Tool icon={Redo2} label={zh ? '重做' : 'Redo'} shortcut={mod + '+Y'} disabled={!history.current.future.length} onClick={() => travel(true)} />
        <span className="wf-divider" />
        <input ref={file} type="file" accept=".json" onChange={importJson} hidden />
        <Tool icon={FileUp} label={zh ? '导入 JSON' : 'Import JSON'} onClick={() => file.current!.click()} />
        <Tool icon={FileDown} label={zh ? '导出 JSON' : 'Export JSON'} onClick={exportJson} />
        <Tool icon={Keyboard} label={zh ? '快捷键' : 'Shortcuts'} onClick={() => togglePanel('keys')} active={panel === 'keys'} />
        <span className="wf-divider" />
        <Tool icon={Play} text label={zh ? '模拟' : 'Simulate'} disabled={!doc.nodes.length} onClick={() => togglePanel('simulation')} active={panel === 'simulation'} />
        <button type="button" className="md-button md-filled md-compact" disabled={saving} onClick={() => void save(true)}>
          <Save size={15} /><span>{zh ? '保存' : 'Save'}</span>
        </button>
      </header>

      <div className="wf-bar wf-navigation">
        <button
          type="button" className="md-button md-tonal md-compact" aria-label={addLabel} title={addLabel + ' (N)'}
          ref={anchor} onClick={() => library ? setLibrary(false) : openLibrary()}
          aria-haspopup="menu" aria-expanded={library}
        >
          <Plus size={17} /> {addLabel}
        </button>
        {library && (
          <AnchoredPopover
            anchorRef={anchor} role="menu" label={addLabel} className="ag-menu-frame" width={214}
            onClose={() => setLibrary(false)}
          >
            <div className="ag-menu-heading">{zh ? '节点库' : 'Node library'}</div>
            <div className="ag-menu-list">
              {nodeTypes.map((type) => {
                const style = nodeStyles[type]
                return (
                  <button
                    key={type} type="button" role="menuitem" data-menu-row data-kind={type}
                    className="ag-menu-item wf-library"
                    disabled={type === 'start' && doc.nodes.some((node) => node.type === 'start')}
                    onClick={() => add(type)}
                  >
                    <style.icon size={16} />{style[zh ? 'zh' : 'en']}
                  </button>
                )
              })}
            </div>
          </AnchoredPopover>
        )}
        <Tool
          icon={multi ? SquareDashedMousePointer : MousePointer2} label={zh ? '多选' : 'Multi-select'}
          active={multi} onClick={() => setMulti(!multi)}
        />
        <span className="wf-divider" />
        <nav className="wf-crumbs">
          <button type="button" className="md-button md-compact" onClick={() => enter()}>{zh ? '主图' : 'Main graph'}</button>
          {path.map((part) => (
            <React.Fragment key={part.id}>
              <ChevronRight size={13} /><button type="button" className="md-button md-compact" onClick={() => enter(part.id)}>{part.title}</button>
            </React.Fragment>
          ))}
        </nav>
        <span className="wf-count">{cards.length} {zh ? '节点' : 'nodes'}</span>
        <Tool icon={PanelRight} active={panel === 'properties'} label={zh ? '属性' : 'Properties'} onClick={() => togglePanel('properties')} />
      </div>

      <div className="wf-workspace">
        <GraphCanvas
          key={revision + '-' + scope}
          ref={canvas}
          cards={cards} selection={selection} zh={zh} multi={multi}
          onSelect={select}
          onMove={(ids, delta) => commit(moveItems(doc, ids, delta))}
          onConnect={connect} onOpen={enter} onAdd={openLibrary}
          onInspect={() => setPanel('properties')}
        >
          {!!selection.length && (
            <div className="wf-float wf-selection">
              <span>{selection.length}</span>
              {selected?.type === 'subgraph'
                ? <Tool icon={Ungroup} label={zh ? '解散子图' : 'Unpack subgraph'} onClick={ungroup} />
                : <Tool icon={Boxes} label={zh ? '封装为子图' : 'Create subgraph'} onClick={group} />}
              <Tool icon={CopyPlus} label={zh ? '创建副本' : 'Duplicate'} onClick={() => paste(copyItems(doc, selection))} />
              <Tool icon={Trash2} label={zh ? '删除' : 'Delete'} onClick={remove} />
            </div>
          )}
        </GraphCanvas>

        {panel && (
          <aside className="wf-inspector">
            <div className="wf-panel-title">
              <strong>{panelTitle}</strong>
              <Tool label={zh ? '关闭' : 'Close'} icon={X} onClick={() => setPanel(null)} />
            </div>
            <div className="wf-properties">
              {panel === 'properties' && (
                <GraphInspector
                  doc={doc} zh={zh} selection={selection} onChange={(next) => commit(next)}
                  onOpen={enter} onGroup={group} onUngroup={ungroup}
                />
              )}
              {panel === 'simulation' && <Simulation doc={doc} zh={zh} />}
              {panel === 'keys' && (
                <>
                  {shortcuts.map(([keys, action]) => (
                    <div key={keys} className="flex items-center justify-between gap-2">
                      {action}<kbd>{keys}</kbd>
                    </div>
                  ))}
                  <p>{zh ? '双击画布添加节点，双击子图进入编辑。拖动端口或依次点按输出与输入完成连接。平板用双指移动和缩放画布。' : 'Double-click the canvas to add nodes, or a subgraph to open it. Drag between ports or tap output then input. Use two fingers to pan and zoom on tablets.'}</p>
                </>
              )}
            </div>
          </aside>
        )}
      </div>
    </section>
  )
}
