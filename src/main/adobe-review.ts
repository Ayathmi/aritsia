import { adobeHost, type AdobeAppTarget } from './adobe-extensions'
import { runAdobeJsx } from './adobe-bridge'

/** Read-only host state for document-bound approvals. Never send local project paths to the model. */
const stateScripts: Record<AdobeAppTarget, string> = {
  photoshop: 'if (app.documents.length) { var d = app.activeDocument; result = [d.id, d.name, d.activeLayer.id, d.historyStates.length, d.activeHistoryState.name, d.saved]; }',
  illustrator: 'if (app.documents.length) { var d = app.activeDocument; result = [d.name, String(d.path), d.saved, d.pageItems.length, d.activeLayer.name]; }',
  after_effects: 'var p = app.project; if (p) result = [p.file ? p.file.fsName : "", p.revision, p.activeItem ? p.activeItem.id : null];',
  premiere_pro: 'var p = app.project; if (p) { var seq = p.activeSequence; result = [p.path, seq ? seq.sequenceID : "", seq ? seq.getPlayerPosition().ticks : "", seq ? seq.getSelection().length : 0]; }'
}

export async function adobeReviewState(name: string, args: Record<string, unknown>) {
  const app = name === 'photoshop_modify_layers' ? 'photoshop'
    : name === 'illustrator_draw_shapes' ? 'illustrator' : adobeHost(args.app)
  const response = await runAdobeJsx(app, stateScripts[app])
  if (!response.ok) throw new Error(response.error || 'Could not inspect the active Adobe document.')
  // Recheck in the same host invocation as the write, after any backup or queued commands.
  const expected = JSON.stringify(JSON.stringify(response.data)).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')
  return '(function () { var result = null; ' + stateScripts[app] +
    ' if (__aritsiaJsonStringify(result) !== ' + expected +
    ') throw new Error("The approved Adobe document or selection changed. Request fresh approval."); })();\n'
}
