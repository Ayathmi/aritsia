import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { buildMotionScript } from './after-effects-motion'

export const hostNames = {
  photoshop: 'Adobe Photoshop', illustrator: 'Adobe Illustrator',
  after_effects: 'Adobe After Effects', premiere_pro: 'Adobe Premiere Pro'
} as const
export type AdobeAppTarget = keyof typeof hostNames

export function adobeHost(name: unknown): AdobeAppTarget {
  if (typeof name !== 'string' || !Object.hasOwn(hostNames, name)) throw new Error('Unknown Adobe host')
  return name as AdobeAppTarget
}

const hostCodes = { photoshop: 'PHXS?', illustrator: 'ILST', after_effects: 'AEFT', premiere_pro: 'PPRO' }

// Read CEP metadata only. A panel's private implementation isn't a callable script entry point.
export function installedPanels(app: AdobeAppTarget, roots = extensionRoots()) {
  const panels: { id: string; name: string; version: string; menus: string[] }[] = []
  for (const root of roots) {
    if (!fs.existsSync(root)) continue
    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const file = path.join(root, entry.name, 'CSXS', 'manifest.xml')
      if (!fs.existsSync(file)) continue
      const xml = fs.readFileSync(file, 'utf8')
      const hosts = [...xml.matchAll(/<Host\s[^>]*\bName\s*=\s*["']([^"']+)["']/gi)]
      if (!hosts.some((m) => new RegExp('^' + hostCodes[app] + '$', 'i').test(m[1]))) continue
      const id = xml.match(/ExtensionBundleId\s*=\s*["']([^"']+)["']/i)?.[1]
      if (!id || panels.some((panel) => panel.id === id)) continue
      panels.push({
        id,
        name: xml.match(/ExtensionBundleName\s*=\s*["']([^"']+)["']/i)?.[1] || entry.name,
        version: xml.match(/ExtensionBundleVersion\s*=\s*["']([^"']+)["']/i)?.[1] || '',
        menus: [...xml.matchAll(/<Menu[^>]*>([^<]+)<\/Menu>/gi)].map((m) => m[1].trim())
      })
    }
  }
  return panels
}

function extensionRoots() {
  const bases = process.platform === 'darwin'
    ? [path.join(os.homedir(), 'Library/Application Support'), '/Library/Application Support']
    : [process.env.APPDATA, process.env.CommonProgramFiles, process.env['CommonProgramFiles(x86)']]
  return bases.flatMap((dir) => dir ? [path.join(dir, 'Adobe', 'CEP', 'extensions')] : [])
}

const selectedComposition = `
var comp = app.project && app.project.activeItem;
if (!(comp instanceof CompItem)) throw new Error("Select a composition in After Effects.");
`
const selectedSequence = `
var seq = app.project && app.project.activeSequence;
if (!seq) throw new Error("Open a sequence in Premiere Pro.");
`

// A script identifier is relative to one of the application's script roots.
function scriptCatalog(host: AdobeAppTarget) {
  return `
var scripts = [], files = {};
function scanScripts(dir, prefix, depth) {
  if (!dir.exists || depth > 6) return;
  var list = dir.getFiles();
  for (var i = 0; i < list.length; i++) {
    var item = list[i];
    if (item.alias) continue;
    var key = prefix + File.decode(item.name);
    if (item instanceof Folder) scanScripts(item, key + "/", depth + 1);
    else if (/\\.(jsx|jsxbin|ffx)$/i.test(item.name)) {
      scripts.push(key); files[key] = item;
    }
  }
}
var baseDir = ${host === 'illustrator' || host === 'photoshop'
    ? 'app.path ? new Folder(app.path).fsName : Folder.startup.fsName'
    : 'Folder.startup.fsName'};
scanScripts(new Folder(baseDir + "/Scripts"), "Scripts/", 0);
scanScripts(new Folder(baseDir + "/Presets"), "Presets/", 0);
if (Folder.fs === "Macintosh") {
  scanScripts(new Folder(Folder.startup.parent.fsName + "/Scripts"), "AppScripts/", 0);
  scanScripts(new Folder(Folder.startup.parent.fsName + "/Presets"), "AppPresets/", 0);
}
`
}

export function inspectHostScript(host: AdobeAppTarget, filter: string) {
  const query = JSON.stringify(filter.toLowerCase())
  const body = {
    after_effects: `
var comp = app.project && app.project.activeItem;
if (comp instanceof CompItem) {
  result.composition = {name:comp.name, width:comp.width, height:comp.height, duration:comp.duration, fps:comp.frameRate, time:comp.time};
  for (var n=0; n<comp.selectedLayers.length; n++) {
    var layer = comp.selectedLayers[n];
    result.selection.push({index:layer.index, name:layer.name, start:layer.startTime, inPoint:layer.inPoint, outPoint:layer.outPoint});
  }
}
var effects = app.effects;
for (var i=0; i<effects.length; i++) {
  var fx = effects[i];
  if (matches(fx.displayName + " " + fx.matchName + " " + fx.category)) result.effects.push({name:fx.displayName, matchName:fx.matchName, category:fx.category});
}`,
    premiere_pro: `
var seq = app.project && app.project.activeSequence;
if (seq) {
  result.sequence = {name:seq.name, width:seq.frameSizeHorizontal, height:seq.frameSizeVertical, playhead:seq.getPlayerPosition().seconds, videoTracks:seq.videoTracks.numTracks};
  var clips = seq.getSelection();
  for(var i=0; i<clips.length; i++) {
    var components = clips[i].components;
    var names = [];
    for(var j=0; j<components.numItems; j++) {
      var c = components[j], props = [];
      for(var k=0; k<c.properties.numItems; k++) props.push(c.properties[k].displayName);
      if(matches(c.displayName + " " + c.matchName)) names.push({name:c.displayName, matchName:c.matchName, properties:props});
    }
    result.selection.push({name:clips[i].name, components:names});
  }
}`,
    photoshop: 'if (app.documents.length) result.document = app.activeDocument.name;',
    illustrator: 'if (app.documents.length) result.document = app.activeDocument.name;'
  }
  return scriptCatalog(host) + `
result = {version:String(app.version), selection:[], effects:[], scripts:[]};
function matches(text) { return String(text).toLowerCase().indexOf(${query}) !== -1; }
for (var s=0; s<scripts.length; s++) if (matches(scripts[s])) result.scripts.push(scripts[s]);
` + body[host] + `
result.effectCount = result.effects.length;
result.effects = result.effects.slice(0,100);
result.scripts = result.scripts.slice(0,120);`
}

export function pluginScript(host: AdobeAppTarget, args: Record<string, unknown>): string {
  const action = String(args.action)
  if (host === 'after_effects' && action.startsWith('motion_')) return buildMotionScript(action, args)
  const label = String(args.name ?? '').trim()
  if (!label) throw new Error('A script, menu, effect, or action name is required.')
  const name = JSON.stringify(label)
  if (action === 'run_script' || (host === 'after_effects' && action === 'apply_preset')) {
    const preset = action === 'apply_preset'
    if (preset ? !/\.ffx$/i.test(label) : !/\.jsx(bin)?$/i.test(label)) throw new Error('Incorrect script or preset type.')
    return scriptCatalog(host) + `
var target = files[${name}];
if (!(target instanceof File)) throw new Error("Choose an installed entry returned by adobe_inspect_host.");
${preset ? selectedComposition + `
if (!comp.selectedLayers.length) throw new Error("Select at least one layer.");
comp.selectedLayers[0].applyPreset(target);` : '$.evalFile(target);'}
result = {executed:${name}};`
  }
  if (host === 'after_effects' && action === 'apply_effect') return selectedComposition + `
var layers = comp.selectedLayers;
if (!layers.length) throw new Error("Select at least one layer.");
for (var i=0; i<layers.length; i++) {
  var group = layers[i].property("ADBE Effect Parade");
  if (!group || !group.canAddProperty(${name})) throw new Error("Effect unavailable for " + layers[i].name);
}
app.beginUndoGroup("Aritsia effect");
try {
  for (var j=0; j<layers.length; j++) layers[j].property("ADBE Effect Parade").addProperty(${name});
  result = {effect:${name}, layers:layers.length};
} finally { app.endUndoGroup(); }`
  if (host === 'after_effects' && action === 'menu') return `
var id = app.findMenuCommandId(${name});
if (!id) throw new Error("This exact menu command is unavailable in the current locale.");
app.executeCommand(id);
result = {dispatched:${name}, commandId:id};`
  if (host === 'illustrator' && action === 'menu') return `app.executeMenuCommand(${name}); result = {dispatched:${name}};`
  if (host === 'illustrator' && action === 'plugin_message') return `
result = app.sendScriptMessage(${name}, ${JSON.stringify(String(args.selector || ''))}, ${JSON.stringify(String(args.value || ''))});`
  if (host === 'photoshop' && action === 'menu') return `app.runMenuItem(stringIDToTypeID(${name})); result = {dispatched:${name}};`
  if ((host === 'photoshop' || host === 'illustrator') && action === 'action') {
    if (!args.action_set) throw new Error('action_set is required')
    const method = host === 'illustrator' ? 'doScript' : 'doAction'
    return `app.${method}(${name}, ${JSON.stringify(String(args.action_set))}); result = {executed:${name}};`
  }
  if (host === 'premiere_pro' && action === 'set_component') {
    if (!args.property || args.value === undefined) throw new Error('property and value are required')
    const value = JSON.parse(String(args.value))
    if (typeof value !== 'number' && typeof value !== 'boolean' && typeof value !== 'string') throw new Error('Use a scalar JSON value.')
    return selectedSequence + `
var clips = seq.getSelection(), changed = 0;
for (var i=0; i<clips.length; i++) {
  var comps = clips[i].components;
  for (var j=0; j<comps.numItems; j++) {
    var component = comps[j];
    if(component.matchName !== ${name} && component.displayName !== ${name}) continue;
    for(var k=0; k<component.properties.numItems; k++) {
      var prop = component.properties[k];
      if (prop.displayName === ${JSON.stringify(String(args.property))}) {
        if (prop.setValue(${JSON.stringify(value)}, true) !== 0) throw new Error("Component rejected the value.");
        changed++;
      }
    }
  }
}
if(!changed) throw new Error("Select clips containing this component and property.");
result = {changed:changed};`
  }
  throw new Error(`Unsupported action ${action} for ${hostNames[host]}`)
}

export function frameScript(app: 'after_effects' | 'premiere_pro', path: string) {
  const dest = JSON.stringify(path.replace(/\\/g, '/'))
  return app === 'after_effects'
    ? selectedComposition + `
comp.saveFrameToPng(comp.time, new File(${dest}));
result = {width:comp.width, height:comp.height};`
    : selectedSequence + `
app.enableQE();
var active = qe.project.getActiveSequence();
if (!active || !active.exportFramePNG) throw new Error("This Premiere host does not support frame export.");
active.exportFramePNG(active.CTI.timecode, ${dest});
result = {width:seq.frameSizeHorizontal, height:seq.frameSizeVertical};`
}

export function insertImageScript(app: 'after_effects' | 'premiere_pro', file: string, name: string, fit: boolean) {
  const source = JSON.stringify(file.replace(/\\/g, '/'))
  return app === 'after_effects'
    ? selectedComposition + `
app.beginUndoGroup("Aritsia import image");
try {
  var item = app.project.importFile(new ImportOptions(new File(${source})));
  var layer = comp.layers.add(item);
  layer.name = ${JSON.stringify(name)};
  if (${fit}) {
    var scale = 100 * Math.min(comp.width/item.width, comp.height/item.height);
    layer.property("ADBE Transform Group").property("ADBE Scale").setValue([scale,scale]);
  }
  result = {layer:layer.name, index:layer.index};
} finally { app.endUndoGroup(); }`
    : selectedSequence + `
var bin = app.project.getInsertionBin();
if (!app.project.importFiles([${source}], true, bin, false)) throw new Error("Could not import image.");
var imported = bin.findItemsMatchingMediaPath(new File(${source}).fsName, true);
if (!imported.length) throw new Error("Imported project item not found.");
var item = imported[imported.length - 1];
if (${fit}) item.setScaleToFrameSize();
var at = seq.getPlayerPosition();
if (!seq.insertClip(item, at, 0, 0)) throw new Error("Could not insert clip at playhead.");
result = {name:item.name, time:at.seconds};`
}
