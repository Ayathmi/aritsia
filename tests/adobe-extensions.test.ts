import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Script } from 'node:vm'
import { describe, expect, it, vi } from 'vitest'
import {
  adobeHost, frameScript, hostNames, inspectHostScript, insertImageScript, installedPanels, pluginScript,
  type AdobeAppTarget
} from '../src/main/adobe-extensions'
import { executeSafeAgentTool, type AgentToolContext } from '../src/main/agent-executor'
import { CONTROL_MODE_ORDER, getAllowedToolNames, SAFE_AGENT_TOOL_SPECS } from '../src/shared/agent-tools'
import { evaluateToolAuthorization } from '../src/shared/capability-policy'

const { waitForUserAsk, executePremiereScript } = vi.hoisted(() => ({
  waitForUserAsk: vi.fn(), executePremiereScript: vi.fn()
}))
vi.mock('../src/core/pure-engine', () => ({ waitForUserAsk }))
vi.mock('../src/main/premiere-host', () => ({ executePremiereScript }))
vi.mock('../src/main/openai-service', () => ({}))

const hosts = Object.keys(hostNames) as AdobeAppTarget[]

describe('Adobe tool permissions', () => {
  it('keeps model schemas aligned with the executor host allowlist', () => {
    for (const name of ['adobe_inspect_host', 'adobe_invoke_plugin', 'adobe_run_jsx', 'adobe_place_image', 'adobe_screenshot']) {
      expect(SAFE_AGENT_TOOL_SPECS[name].parameters).toMatchObject({ properties: { app: { enum: hosts } } })
    }
    for (const host of hosts) expect(adobeHost(host)).toBe(host)
    for (const invalid of [undefined, 'cinema_4d', 'toString']) expect(() => adobeHost(invalid)).toThrow('Unknown Adobe host')
  })

  it.each(CONTROL_MODE_ORDER)('enforces visibility and mode-specific plugin approval in %s', (controlMode) => {
    const allowedBuiltInTools = getAllowedToolNames(controlMode, { enableAdobeTools: true })
    const disabled = getAllowedToolNames(controlMode, { enableAdobeTools: false })
    const mayWrite = controlMode !== 'read_only' && controlMode !== 'fill_prompt'
    for (const toolName of ['adobe_inspect_host', 'adobe_invoke_plugin', 'adobe_run_jsx']) {
      expect(disabled).not.toContain(toolName)
      const decision = evaluateToolAuthorization({
        toolName, controlMode, allowedBuiltInTools, isMcpTool: false,
        generatedImagesThisTurn: 0, toolCallsThisTurn: 0
      })
      if (toolName === 'adobe_inspect_host') {
        expect(decision).toMatchObject({ allowed: controlMode !== 'read_only', requiresConfirmation: false })
      } else {
        expect(decision).toMatchObject({ allowed: mayWrite, requiresConfirmation: mayWrite && controlMode !== 'unrestricted' })
        if (mayWrite) expect(decision.riskLevel).toBe('high')
      }
    }
  })
})

class File {
  static decode = decodeURIComponent
  name: string
  constructor(public fsName: string, public alias = false) {
    this.name = fsName.split('/').at(-1)!
  }
}

class Folder extends File {
  static startup = { fsName: '/app' }
  exists = true
  getFiles(): File[] {
    switch (this.fsName) {
      case '/app/Scripts': return [new Folder('/app/Scripts/Tools'), new File('alias.jsx', true), new File('notes.txt')]
      case '/app/Scripts/Tools': return [new File('Draw%20Frame.jsxbin')]
      case '/app/Presets': return [new File('Fade.ffx')]
      default: return []
    }
  }
}

class CompItem {
  name = 'Composition'
  width = 1920
  height = 1080
  time = 10
  frameRate = 24
  duration = 20
  constructor(public selectedLayers: object[]) {}
}

function run(body: string, app: object, globals: Record<string, unknown> = {}) {
  return new Script(`var result;\n${body}\nresult`).runInNewContext({ app, File, Folder, CompItem, ...globals })
}

function collection<T>(...items: T[]) {
  return Object.assign(items, { numItems: items.length })
}

function premiere(setValue = vi.fn(() => 0)) {
  const opacity = { displayName: 'Opacity', setValue }
  const effect = { displayName: 'Opacity', matchName: 'AE.ADBE Opacity', properties: collection(opacity) }
  const seq = {
    name: 'Cut', frameSizeHorizontal: 1280, frameSizeVertical: 720, videoTracks: { numTracks: 2 },
    getPlayerPosition: () => ({ seconds: 3 }), getSelection: () => [{ name: 'Take 1', components: collection(effect) }]
  }
  return { version: '25.0', project: { name: 'Film', activeSequence: seq } }
}

describe('Adobe extension discovery and host scripts', () => {
  it('selects matching CEP manifests without duplicates across install locations', () => {
    const root = mkdtempSync(join(tmpdir(), 'aritsia-cep-fixture-'))
    try {
      const dir = join(root, 'Panel', 'CSXS')
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, 'manifest.xml'), `<ExtensionManifest ExtensionBundleId="studio.panel"
        ExtensionBundleName="Studio Panel" ExtensionBundleVersion="4.2">
        <HostList><Host Name="AEFT"/><Host Name='PHXS'/></HostList>
        <Menu>Studio</Menu></ExtensionManifest>`)
      for (const host of ['after_effects', 'photoshop'] as const) {
        expect(installedPanels(host, [root, root])).toEqual([
          { id: 'studio.panel', name: 'Studio Panel', version: '4.2', menus: ['Studio'] }
        ])
      }
      expect(installedPanels('premiere_pro', [root])).toEqual([])
      expect(installedPanels('illustrator', [root])).toEqual([])
    } finally {
      rmSync(root, { recursive: true })
    }
  })

  it.each(hosts)('only runs listed JSX entries in %s', (host) => {
    const name = 'Scripts/Tools/Draw Frame.jsxbin'
    const $ = { evalFile: vi.fn() }
    const app = { version: 25, documents: [], project: {}, effects: [] }
    expect(run(inspectHostScript(host, 'fRaMe'), app).scripts).toEqual([name])
    const execute = (name: string) => run(pluginScript(host, { action: 'run_script', name }), app, { $ })
    expect(() => execute('Scripts/alias.jsx')).toThrow(/installed entry/)
    expect(() => execute('unlisted.jsx')).toThrow(/installed entry/)
    expect(() => execute('Presets/Fade.ffx')).toThrow(/Incorrect script/)
    expect(execute(name)).toEqual({ executed: name })
    expect($.evalFile).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ name: 'Draw%20Frame.jsxbin' }))
  })

  it.each(['photoshop', 'illustrator'] as const)('inspects a %s document and dispatches named commands', (host) => {
    const name = '画板 "A"'
    const app = {
      documents: [{}], activeDocument: { name }, doScript: vi.fn(), doAction: vi.fn(), executeMenuCommand: vi.fn(),
      runMenuItem: vi.fn(), sendScriptMessage: vi.fn(() => 'ok')
    }
    expect(run(inspectHostScript(host, ''), app).document).toBe(name)
    expect(() => pluginScript(host, { action: 'action', name })).toThrow(/action_set/)
    run(pluginScript(host, { action: 'action', name, action_set: 'Studio' }), app)
    expect(host === 'illustrator' ? app.doScript : app.doAction).toHaveBeenCalledWith(name, 'Studio')
    run(pluginScript(host, { action: 'menu', name }), app, { stringIDToTypeID: () => 42 })
    if (host === 'photoshop') {
      expect(app.runMenuItem).toHaveBeenCalledWith(42)
      expect(() => pluginScript(host, { action: 'plugin_message', name })).toThrow(/Unsupported action/)
    } else {
      expect(app.executeMenuCommand).toHaveBeenCalledWith(name)
      expect(run(pluginScript(host, { action: 'plugin_message', name, selector: 'get', value: 'a\nb' }), app)).toBe('ok')
      expect(app.sendScriptMessage).toHaveBeenCalledWith(name, 'get', 'a\nb')
    }
  })

  it('inspects an AE selection and validates every target before applying an effect', () => {
    const name = 'ADBE Blur'
    const effect = { canAddProperty: vi.fn(() => true), addProperty: vi.fn() }
    const layer = { name: 'Title', index: 1, property: () => effect, applyPreset: vi.fn() }
    const comp = new CompItem([layer])
    const app = {
      project: { activeItem: comp }, beginUndoGroup: vi.fn(), endUndoGroup: vi.fn(),
      effects: [{ displayName: '模糊', matchName: name }, { displayName: 'Color' }]
    }
    expect(run(inspectHostScript('after_effects', 'blur'), app)).toMatchObject({
      composition: { name: comp.name, fps: 24 }, selection: [{ name: layer.name, index: 1 }],
      effectCount: 1, effects: [{ name: '模糊', matchName: name }]
    })
    const body = pluginScript('after_effects', { action: 'apply_effect', name })
    expect(() => run(body, {})).toThrow(/composition/)
    comp.selectedLayers.push({ name: 'Camera', property: () => null })
    expect(() => run(body, app)).toThrow(/Camera/)
    expect(effect.addProperty).not.toHaveBeenCalled()
    comp.selectedLayers.pop()
    expect(run(body, app)).toEqual({ effect: name, layers: 1 })
    expect(effect.addProperty).toHaveBeenCalledWith(name)
    expect(app.endUndoGroup).toHaveBeenCalledOnce()
    run(pluginScript('after_effects', { action: 'apply_preset', name: 'Presets/Fade.ffx' }), app)
    expect(layer.applyPreset).toHaveBeenCalledWith(expect.objectContaining({ name: 'Fade.ffx' }))
  })

  it('requires a localized menu and routes Motion actions without a script name', () => {
    const body = pluginScript('after_effects', { action: 'menu', name: 'Open' })
    const app = { findMenuCommandId: vi.fn(() => 0), executeCommand: vi.fn() }
    expect(() => run(body, app)).toThrow(/menu command/)
    app.findMenuCommandId.mockReturnValue(7)
    expect(run(body, app)).toEqual({ dispatched: 'Open', commandId: 7 })
    expect(app.executeCommand).toHaveBeenCalledWith(7)
    for (const action of ['motion_ease', 'motion_stagger', 'motion_anchor', 'motion_clone', 'motion_echo']) {
      expect(() => new Script(pluginScript('after_effects', { action }))).not.toThrow()
    }
  })

  it('inspects Premiere clips and passes scalar values to matching component properties', () => {
    const setValue = vi.fn(() => 0)
    const app = premiere(setValue)
    expect(run(inspectHostScript('premiere_pro', 'Opacity'), app)).toMatchObject({
      sequence: { name: 'Cut', videoTracks: 2, playhead: 3 },
      selection: [{ name: 'Take 1', components: [{ name: 'Opacity', properties: ['Opacity'] }] }]
    })
    const script = (value: string, property = 'Opacity') => pluginScript('premiere_pro', {
      action: 'set_component', name: 'AE.ADBE Opacity', property, value
    })
    expect(() => script('[]')).toThrow(/scalar/)
    expect(() => run(script('0'), {})).toThrow(/sequence/)
    expect(() => run(script('0', 'Missing'), app)).toThrow(/component and property/)
    for (const value of [0, false, 'a"b']) {
      expect(run(script(JSON.stringify(value)), app)).toEqual({ changed: 1 })
      expect(setValue).toHaveBeenLastCalledWith(value, true)
    }
    setValue.mockReturnValue(1)
    expect(() => run(script('40'), app)).toThrow(/rejected/)
  })

  it('captures an AE frame and fits a still to the composition in one undo group', () => {
    const setValue = vi.fn()
    const layer = { index: 1, property: () => ({ property: () => ({ setValue }) }) }
    const comp = Object.assign(new CompItem([]), { saveFrameToPng: vi.fn(), layers: { add: () => layer } })
    const app = {
      project: { activeItem: comp, importFile: () => ({ width: 960, height: 960 }) },
      beginUndoGroup: vi.fn(), endUndoGroup: vi.fn()
    }
    run(frameScript('after_effects', 'D:\\test.png'), app)
    expect(comp.saveFrameToPng).toHaveBeenCalledWith(comp.time, expect.objectContaining({ fsName: 'D:/test.png' }))
    const script = insertImageScript('after_effects', 'D:\\test.png', 'Test', true)
    expect(run(script, app, { ImportOptions: class {} })).toEqual({ layer: 'Test', index: 1 })
    expect(setValue).toHaveBeenCalledWith([112.5, 112.5])
    expect(app.endUndoGroup).toHaveBeenCalledOnce()
  })

  it('exports the current Premiere frame and inserts a still on V1 at the playhead', () => {
    const app = { ...premiere(), enableQE: vi.fn() }
    const active = { CTI: { timecode: '00:00:03:00' }, exportFramePNG: vi.fn() }
    const qe = { project: { getActiveSequence: () => active } }
    const file = 'D:/test.png'
    const item = { name: 'test.png', setScaleToFrameSize: vi.fn() }
    const insertClip = vi.fn(() => true)
    Object.assign(app.project, {
      getInsertionBin: () => ({ findItemsMatchingMediaPath: () => [item] }),
      importFiles: () => true
    })
    Object.assign(app.project.activeSequence, { insertClip })
    expect(run(frameScript('premiere_pro', file), app, { qe })).toEqual({ width: 1280, height: 720 })
    expect(active.exportFramePNG).toHaveBeenCalledWith(active.CTI.timecode, file)
    expect(run(insertImageScript('premiere_pro', file, 'test', true), app)).toEqual({ name: item.name, time: 3 })
    expect(item.setScaleToFrameSize).toHaveBeenCalledOnce()
    expect(insertClip).toHaveBeenCalledWith(item, { seconds: 3 }, 0, 0)
  })

  it.each(['after_effects', 'premiere_pro'] as const)('checks the active timeline for frame export and import in %s', (host) => {
    const destination = 'C:\\Frames\\海报.png'
    expect(() => run(frameScript(host, destination), {})).toThrow(/composition|sequence/)
    expect(() => run(insertImageScript(host, destination, '"Title"', true), {})).toThrow(/composition|sequence/)
  })
})

describe('Adobe executor → bridge → Premiere ExtendScript', () => {
  it('blocks unapproved work and backs up the saved project before invoking a confirmed plugin', async () => {
    const root = mkdtempSync(join(tmpdir(), 'aritsia-adobe-tool-'))
    const source = join(root, 'Film.prproj')
    const setValue = vi.fn(() => 0)
    const app = premiere(setValue)
    Object.assign(app.project, { path: source })
    const append = vi.fn()
    const ctx = {
      sessionId: 'test', controlMode: 'auto_generate', generatedDir: root, history: [], generatedCountThisTurn: 0,
      settings: { locale: 'en_US', enableAdobeTools: true },
      storage: {
        getWorkspace: () => null, getCacheDir: () => root, getStorageRoot: () => root,
        getPsdLayerCacheDir: () => root
      },
      emitText: vi.fn(), auditLog: { append }, signal: new AbortController().signal
    } as unknown as AgentToolContext
    const invoke = () => executeSafeAgentTool('tool', 'adobe_invoke_plugin', JSON.stringify({
      app: 'premiere_pro', action: 'set_component', name: 'Opacity', property: 'Opacity', value: '80'
    }), ctx)

    // Stand in for the CEP host only. Exercise the real JSX wrapper, result file, and audit trail.
    class ResultFile extends File {
      open() {}
      write(text: string) { writeFileSync(this.fsName, '\uFEFF' + text) }
      close() {}
    }
    executePremiereScript.mockImplementation(async (jsx: string) => {
      new Script(readFileSync(jsx, 'utf8')).runInNewContext({ app, File: ResultFile })
    })
    try {
      writeFileSync(source, 'original')
      vi.stubGlobal('process', Object.create(process, { platform: { value: 'darwin' } }))
      ctx.settings.enableAdobeTools = false
      expect((await invoke()).ok).toBe(false)
      expect(waitForUserAsk).not.toHaveBeenCalled()
      ctx.settings.enableAdobeTools = true
      waitForUserAsk.mockResolvedValueOnce({ answer: 'Deny' })
      expect((await invoke()).ok).toBe(false)
      expect(setValue).not.toHaveBeenCalled()

      waitForUserAsk.mockResolvedValue({ answer: 'Approve once' })
      const result = await invoke()
      expect(result).toMatchObject({
        ok: true, payload: { app: 'premiere_pro', data: { changed: 1 }, hostVersion: '25.0' }
      })
      expect(setValue).toHaveBeenCalledExactlyOnceWith(80, true)
      expect(readFileSync(String(result.payload.backupPath), 'utf8')).toBe('original')
      expect(append).toHaveBeenCalledWith(expect.objectContaining({
        category: 'jsx_exec', action: 'adobe_invoke_plugin:premiere_pro', outcome: 'allowed'
      }), expect.anything())

      ctx.settings.enableAssistedReview = true
      setValue.mockReturnValue(1)
      expect(await invoke()).toMatchObject({ ok: false, summary: expect.stringMatching(/rejected/) })
      expect(waitForUserAsk).toHaveBeenCalledTimes(3)
      const before = setValue.mock.calls.length
      waitForUserAsk.mockImplementationOnce(async () => {
        Object.assign(app.project, { path: join(root, 'Other.prproj') })
        return { answer: 'Approve once', skipped: false }
      })
      await expect(invoke()).rejects.toThrow('Reviewed action or file changed')
      expect(setValue).toHaveBeenCalledTimes(before)

      ctx.controlMode = 'unrestricted'
      ctx.taintedByUntrustedData = true
      Object.assign(app.project, { path: source })
      setValue.mockReturnValue(0)
      const unrestricted = await invoke()
      expect(unrestricted).toMatchObject({ ok: true, payload: { data: { changed: 1 } } })
      expect(waitForUserAsk).toHaveBeenCalledTimes(4)
      expect(setValue).toHaveBeenCalledTimes(before + 1)
      expect(readFileSync(String(unrestricted.payload.backupPath), 'utf8')).toBe('original')
    } finally {
      vi.unstubAllGlobals()
      rmSync(root, { recursive: true })
    }
  })
})
