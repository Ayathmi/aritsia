import fs from 'fs'
import os from 'os'
import path from 'path'
import { execFile, spawn } from 'child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { frameScript, hostNames, insertImageScript, type AdobeAppTarget } from './adobe-extensions'
import { promisify } from 'util'
import { CommandPool } from '../core/command-pool'
import { commandScope } from './command-scope'

const execFileAsync = promisify(execFile)

export type { AdobeAppTarget } from './adobe-extensions'

/**
 * ES3-compatible JSON serializer injected into ExtendScript (.jsx) because
 * Adobe Photoshop / Illustrator ExtendScript runtimes lack native JSON.stringify.
 */
const ES3_JSON_HELPER = `
function __aritsiaJsonStringify(val) {
  if (val === null || val === undefined) return "null";
  var t = typeof val;
  if (t === "number") return isFinite(val) ? String(val) : "null";
  if (t === "boolean") return val ? "true" : "false";
  if (t === "string") {
    return '"' + val.replace(/\\\\/g, "\\\\\\\\").replace(/"/g, '\\\\"').replace(/\\r/g, "\\\\r").replace(/\\n/g, "\\\\n").replace(/\\t/g, "\\\\t") + '"';
  }
  if (val instanceof Array) {
    var arr = [];
    for (var i = 0; i < val.length; i++) arr.push(__aritsiaJsonStringify(val[i]));
    return "[" + arr.join(",") + "]";
  }
  if (t === "object") {
    var props = [];
    for (var k in val) {
      if (val.hasOwnProperty && !val.hasOwnProperty(k)) continue;
      if (typeof val[k] === "function" || val[k] === undefined) continue;
      props.push(__aritsiaJsonStringify(String(k)) + ":" + __aritsiaJsonStringify(val[k]));
    }
    return "{" + props.join(",") + "}";
  }
  return "null";
}
`

function escapeForJsxString(s: string): string {
  return s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r/g, '\\r').replace(/\n/g, '\\n')
}

function findMacAdobeAppName(app: AdobeAppTarget): string {
  const prefix = hostNames[app]
  try {
    const dirs = fs.readdirSync('/Applications')
    const matchDir = dirs
      .filter((d) => d.startsWith(prefix))
      .sort()
      .reverse()[0]
    if (matchDir) {
      const innerApps = fs
        .readdirSync(path.join('/Applications', matchDir))
        .filter((f) => f.startsWith(prefix) && f.endsWith('.app'))
      if (innerApps.length > 0) {
        return innerApps[0].replace(/\.app$/i, '')
      }
      return matchDir
    }
  } catch {
    // fallback generic name
  }
  return prefix
}

function afterEffectsBinary() {
  if (process.env.ARITSIA_AFTERFX) return process.env.ARITSIA_AFTERFX
  const adobe = path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Adobe')
  const exe = fs.readdirSync(adobe).filter((name) => name.startsWith('Adobe After Effects'))
    .sort().reverse().map((name) => path.join(adobe, name, 'Support Files', 'AfterFX.exe'))
    .find((file) => fs.existsSync(file))
  if (!exe) throw new Error('Install After Effects or set ARITSIA_AFTERFX to the AfterFX executable.')
  return exe
}

async function runAfterEffects(jsx: string, result: string, timeout: number) {
  const deadline = Date.now() + timeout
  let launchError: Error | undefined
  if (process.platform === 'win32') {
    const child = spawn(afterEffectsBinary(), ['-r', jsx], { windowsHide: true, stdio: 'ignore' })
    child.on('error', (error) => { launchError = error })
    child.unref()
  } else {
    const app = findMacAdobeAppName('after_effects')
    await execFileAsync('osascript', ['-e',
      `on run argv\nset scriptFile to POSIX file (item 1 of argv) as alias\ntell application "${app}" to DoScriptFile scriptFile\nend run`,
      jsx], { timeout })
  }
  // AfterFX may keep its process alive, or forward the job to another instance.
  while (!fs.existsSync(result)) {
    if (launchError) throw launchError
    if (Date.now() >= deadline) throw new Error('After Effects did not return a result. Check Allow Scripts to Write Files and Access Network.')
    await delay(100)
  }
}

// Adobe hosts share active-document state. Dispatch different hosts concurrently
// but finish one operation before changing the same host's state again.
const hosts = new CommandPool(4)

export function runAdobeJsx(
  app: AdobeAppTarget,
  userScript: string,
  timeoutMs = 30_000
): Promise<{ ok: boolean; data: unknown; error?: string }> {
  return hosts.run([app], () => executeJsx(app, userScript, timeoutMs), commandScope.getStore())
}

async function executeJsx(
  app: AdobeAppTarget,
  userScript: string,
  timeoutMs: number
): Promise<{ ok: boolean; data: unknown; error?: string }> {
  const tmpDir = path.join(os.tmpdir(), 'aritsia-adobe')
  fs.mkdirSync(tmpDir, { recursive: true })
  const stamp = crypto.randomUUID()
  const jsxPath = path.join(tmpDir, `run_${app}_${stamp}.jsx`)
  const outPath = path.join(tmpDir, `out_${app}_${stamp}.json`)

  const output = app === 'after_effects' ? outPath + '.partial' : outPath
  const wrappedScript = `
${ES3_JSON_HELPER}
(function() {
  var __outFile = new File("${escapeForJsxString(output.replace(/\\/g, '/'))}");
  __outFile.encoding = "UTF-8";
  var __payload = { ok: true, data: null };
  try {
    var result = null;
    ${userScript}
    __payload.data = result;
  } catch (e) {
    __payload = { ok: false, error: (e && e.message) ? String(e.message) : String(e) };
  }
  __outFile.open("w");
  __outFile.write(__aritsiaJsonStringify(__payload));
  __outFile.close();
  ${app === 'after_effects' ? '__outFile.rename(' + JSON.stringify(path.basename(outPath)) + ');' : ''}
})();
`
  fs.writeFileSync(jsxPath, wrappedScript, 'utf8')

  try {
    if (process.platform !== 'win32' && process.platform !== 'darwin') {
      throw new Error('Adobe automation requires Windows or macOS.')
    }
    if (app === 'premiere_pro') {
      const { executePremiereScript } = await import('./premiere-host')
      await executePremiereScript(jsxPath, timeoutMs)
    } else if (app === 'after_effects') {
      await runAfterEffects(jsxPath, outPath, timeoutMs)
    } else if (process.platform === 'win32') {
      const progId = app === 'photoshop' ? 'Photoshop.Application' : 'Illustrator.Application'
      const escapedJsx = jsxPath.replace(/'/g, "''")
      const psScript = `
$ErrorActionPreference = 'Stop'
try {
  $app = [Runtime.InteropServices.Marshal]::GetActiveObject('${progId}')
} catch {
  $app = New-Object -ComObject '${progId}'
}
$null = $app.DoJavaScriptFile('${escapedJsx}')
`
      await execFileAsync(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', psScript],
        { timeout: timeoutMs, windowsHide: true }
      )
    } else {
      const macApp = findMacAdobeAppName(app)
      const escapedJsx = jsxPath.replace(/"/g, '\\"')
      const appleScript = `tell application "${macApp}" to do javascript file (POSIX file "${escapedJsx}")`
      await execFileAsync('osascript', ['-e', appleScript], { timeout: timeoutMs })
    }

    if (!fs.existsSync(outPath)) {
      throw new Error('The host returned no script result.')
    }
    const raw = fs.readFileSync(outPath, 'utf8').replace(/^\uFEFF/, '')
    const parsed = JSON.parse(raw) as { ok?: boolean; data?: unknown; error?: string }
    if (parsed.ok === false) {
      return { ok: false, data: null, error: parsed.error || 'ExtendScript error' }
    }
    return { ok: true, data: parsed.data }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    return {
      ok: false,
      data: null,
      error: `Failed to execute JSX in ${hostNames[app]}: ${msg}`
    }
  } finally {
    try {
      if (fs.existsSync(jsxPath)) fs.unlinkSync(jsxPath)
    } catch {
      // ignore
    }
    try {
      if (fs.existsSync(outPath)) fs.unlinkSync(outPath)
      if (output !== outPath && fs.existsSync(output)) fs.unlinkSync(output)
    } catch {
      // ignore
    }
  }
}

/**
 * S09: Detect running Adobe host version and provide compatibility notes before running JSX.
 */
export async function detectAdobeVersion(
  app: AdobeAppTarget
): Promise<{ ok: boolean; version?: string; activeDocument?: string; error?: string }> {
  const res = await runAdobeJsx(
    app,
    app === 'after_effects'
      ? 'result = {version:String(app.version),activeDocument:app.project && app.project.file ? app.project.file.name : ""};'
      : app === 'premiere_pro'
      ? 'result = {version:String(app.version),activeDocument:app.project ? String(app.project.name || "") : ""};'
      : `result = { version: String(app.version || ""), activeDocument: app.documents.length > 0 ? String(app.activeDocument.name || "") : "" };`,
    15_000
  )
  if (!res.ok) return { ok: false, error: res.error }
  const d = (res.data || {}) as { version?: string; activeDocument?: string }
  return { ok: true, version: d.version, activeDocument: d.activeDocument }
}

/**
 * S09: Automatically save a non-destructive backup copy of the active Adobe document
 * before custom JSX. Only Photoshop can save a copy of unsaved changes.
 */
export async function backupActiveAdobeDocument(
  app: AdobeAppTarget,
  backupDir: string
): Promise<{ ok: boolean; backupPath?: string; docName?: string; error?: string }> {
  fs.mkdirSync(backupDir, { recursive: true })
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  if (app !== 'photoshop') {
    // Calling saveAs on a live Illustrator document would redirect all later edits to the backup.
    const paths = {
      after_effects: 'result = app.project && app.project.file ? app.project.file.fsName : "";',
      premiere_pro: 'result = app.project && app.project.path ? app.project.path : "";',
      illustrator: 'result = ""; if (app.documents.length && app.activeDocument.path && app.activeDocument.fullName.exists) result = app.activeDocument.fullName.fsName;'
    }
    const active = await runAdobeJsx(app, paths[app])
    if (!active.ok) return { ok: false, error: active.error }
    if (!active.data) return { ok: true }
    const source = String(active.data)
    const backupPath = path.join(backupDir, `adobe_${app}_${stamp}${path.extname(source)}`)
    await fs.promises.copyFile(source, backupPath)
    return { ok: true, backupPath, docName: path.basename(source) }
  }
  const backupPath = path.join(backupDir, `adobe_${app}_backup_${stamp}.psd`)
  const jsxTarget = escapeForJsxString(backupPath.replace(/\\/g, '/'))

  const script = `
if (app.documents.length === 0) {
  result = { skipped: true };
} else {
  var doc = app.activeDocument;
  var opts = new PhotoshopSaveOptions();
  opts.layers = true;
  opts.alphaChannels = true;
  doc.saveAs(new File("${jsxTarget}"), opts, true, Extension.LOWERCASE);
  result = { skipped: false, docName: String(doc.name || "") };
}
`
  const res = await runAdobeJsx(app, script, 30_000)
  if (!res.ok) return { ok: false, error: res.error }
  const d = (res.data || {}) as { skipped?: boolean; docName?: string }
  if (d.skipped) return { ok: true }
  return { ok: true, backupPath: fs.existsSync(backupPath) ? backupPath : undefined, docName: d.docName }
}

export async function adobeScreenshot(
  app: AdobeAppTarget,
  outputDir: string,
  maxDimension = 1280
): Promise<{ ok: boolean; imagePath?: string; width?: number; height?: number; error?: string }> {
  fs.mkdirSync(outputDir, { recursive: true })
  const outPng = path.join(outputDir, `adobe_${app}_${crypto.randomUUID()}.png`)
  const jsxPng = escapeForJsxString(outPng.replace(/\\/g, '/'))

  const script = app === 'after_effects' || app === 'premiere_pro'
    ? frameScript(app, outPng)
    : app === 'photoshop'
      ? `
if (app.documents.length === 0) throw new Error("No active Photoshop document is open.");
var doc = app.activeDocument;
var dup = doc.duplicate("aritsia_tmp_snap", true);
try {
  var w = dup.width.as("px");
  var h = dup.height.as("px");
  var maxD = ${Math.max(256, Math.min(2048, maxDimension))};
  if (w > maxD || h > maxD) {
    if (w >= h) dup.resizeImage(UnitValue(maxD, "px"), null, null, ResampleMethod.BICUBIC);
    else dup.resizeImage(null, UnitValue(maxD, "px"), null, ResampleMethod.BICUBIC);
  }
  var opts = new PNGSaveOptions();
  opts.compression = 6;
  dup.saveAs(new File("${jsxPng}"), opts, true, Extension.LOWERCASE);
  result = { width: Math.round(dup.width.as("px")), height: Math.round(dup.height.as("px")), docName: doc.name };
} finally {
  dup.close(SaveOptions.DONOTSAVECHANGES);
}
`
      : `
if (app.documents.length === 0) throw new Error("No active Illustrator document is open.");
var doc = app.activeDocument;
var opts = new ExportOptionsPNG24();
opts.artBoardClipping = true;
opts.transparency = true;
var ab = doc.artboards[doc.artboards.getActiveArtboardIndex()].artboardRect;
var abW = Math.abs(ab[2] - ab[0]);
var abH = Math.abs(ab[1] - ab[3]);
var maxD = ${Math.max(256, Math.min(2048, maxDimension))};
var scale = 100;
if (abW > maxD || abH > maxD) {
  scale = Math.max(10, Math.round((maxD / Math.max(abW, abH)) * 100));
}
opts.horizontalScale = scale;
opts.verticalScale = scale;
doc.exportFile(new File("${jsxPng}"), ExportType.PNG24, opts);
result = { width: Math.round(abW * scale / 100), height: Math.round(abH * scale / 100), docName: doc.name };
`

  const res = await runAdobeJsx(app, script, 45_000)
  if (!res.ok || !fs.existsSync(outPng)) {
    return { ok: false, error: res.error || 'Failed to capture Adobe canvas screenshot' }
  }
  const d = (res.data || {}) as { width?: number; height?: number }
  return { ok: true, imagePath: outPng, width: d.width, height: d.height }
}

export async function illustratorInspectDocument(maxItemsPerLayer = 50) {
  const limit = Math.max(1, Math.min(200, maxItemsPerLayer))
  const script = `
if (app.documents.length === 0) throw new Error("No active Illustrator document is open.");
var doc = app.activeDocument;
function colorToObj(c) {
  if (!c) return null;
  if (c.typename === "RGBColor") return { type: "RGB", r: Math.round(c.red), g: Math.round(c.green), b: Math.round(c.blue) };
  if (c.typename === "CMYKColor") return { type: "CMYK", c: Math.round(c.cyan), m: Math.round(c.magenta), y: Math.round(c.yellow), k: Math.round(c.black) };
  if (c.typename === "GrayColor") return { type: "Gray", gray: Math.round(c.gray) };
  return { type: String(c.typename || "unknown") };
}
function inspectLayer(layer, depth) {
  var items = [];
  var count = Math.min(layer.pageItems.length, ${limit});
  for (var i = 0; i < count; i++) {
    var it = layer.pageItems[i];
    var info = {
      name: it.name || "",
      typename: it.typename,
      left: Math.round(it.left * 100) / 100,
      top: Math.round(it.top * 100) / 100,
      width: Math.round(it.width * 100) / 100,
      height: Math.round(it.height * 100) / 100,
      opacity: it.opacity,
      hidden: Boolean(it.hidden),
      locked: Boolean(it.locked)
    };
    if (it.typename === "PathItem") {
      info.filled = Boolean(it.filled);
      info.stroked = Boolean(it.stroked);
      if (it.filled) info.fillColor = colorToObj(it.fillColor);
      if (it.stroked) { info.strokeColor = colorToObj(it.strokeColor); info.strokeWidth = it.strokeWidth; }
      info.closed = Boolean(it.closed);
    } else if (it.typename === "TextFrame") {
      info.contents = String(it.contents || "").slice(0, 200);
    }
    items.push(info);
  }
  var sublayers = [];
  if (depth < 5) {
    for (var s = 0; s < layer.layers.length; s++) {
      sublayers.push(inspectLayer(layer.layers[s], depth + 1));
    }
  }
  return {
    name: layer.name,
    visible: Boolean(layer.visible),
    locked: Boolean(layer.locked),
    opacity: layer.opacity,
    totalPageItems: layer.pageItems.length,
    items: items,
    sublayers: sublayers
  };
}
var artboards = [];
for (var a = 0; a < doc.artboards.length; a++) {
  var r = doc.artboards[a].artboardRect;
  artboards.push({ name: doc.artboards[a].name, left: r[0], top: r[1], right: r[2], bottom: r[3] });
}
var layers = [];
for (var l = 0; l < doc.layers.length; l++) layers.push(inspectLayer(doc.layers[l], 0));
result = {
  name: doc.name,
  width: doc.width,
  height: doc.height,
  colorSpace: String(doc.documentColorSpace),
  artboards: artboards,
  layers: layers
};
`
  return await runAdobeJsx('illustrator', script)
}

export async function illustratorDrawShapes(
  layerName: string | undefined,
  shapes: Array<Record<string, unknown>>,
  documentCheck = ''
) {
  const shapesJson = JSON.stringify(shapes || [])
  const safeLayer = escapeForJsxString(layerName || 'Aritsia Shapes')
  const script = `
if (app.documents.length === 0) throw new Error("No active Illustrator document is open.");
var doc = app.activeDocument;
var targetLayer = null;
for (var i = 0; i < doc.layers.length; i++) {
  if (doc.layers[i].name === "${safeLayer}") { targetLayer = doc.layers[i]; break; }
}
if (!targetLayer) {
  targetLayer = doc.layers.add();
  targetLayer.name = "${safeLayer}";
}
targetLayer.locked = false;
targetLayer.visible = true;

function makeRgb(arr) {
  var c = new RGBColor();
  c.red = Math.max(0, Math.min(255, Number(arr[0] || 0)));
  c.green = Math.max(0, Math.min(255, Number(arr[1] || 0)));
  c.blue = Math.max(0, Math.min(255, Number(arr[2] || 0)));
  return c;
}

var specs = ${shapesJson};
var created = 0;
for (var s = 0; s < specs.length; s++) {
  var sp = specs[s];
  var item = null;
  if (sp.type === "rect") {
    item = targetLayer.pathItems.rectangle(Number(sp.y || 0), Number(sp.x || 0), Number(sp.width || 100), Number(sp.height || 100));
  } else if (sp.type === "ellipse") {
    item = targetLayer.pathItems.ellipse(Number(sp.y || 0), Number(sp.x || 0), Number(sp.width || 100), Number(sp.height || 100));
  } else if (sp.type === "path" && sp.points && sp.points.length >= 2) {
    item = targetLayer.pathItems.add();
    item.setEntirePath(sp.points);
    item.closed = Boolean(sp.closed);
  } else if (sp.type === "text") {
    var tf = targetLayer.textFrames.add();
    tf.contents = String(sp.text || "");
    tf.position = [Number(sp.x || 0), Number(sp.y || 0)];
    if (sp.fontSize) tf.textRange.characterAttributes.size = Number(sp.fontSize);
    if (sp.fillRgb) tf.textRange.characterAttributes.fillColor = makeRgb(sp.fillRgb);
    item = tf;
  }
  if (item) {
    if (sp.name) item.name = String(sp.name);
    if (sp.opacity !== undefined) item.opacity = Number(sp.opacity);
    if (item.typename === "PathItem") {
      if (sp.fillRgb) { item.filled = true; item.fillColor = makeRgb(sp.fillRgb); }
      else { item.filled = false; }
      if (sp.strokeRgb) { item.stroked = true; item.strokeColor = makeRgb(sp.strokeRgb); item.strokeWidth = Number(sp.strokeWidth || 1); }
      else { item.stroked = false; }
    }
    created++;
  }
}
result = { layerName: targetLayer.name, createdCount: created };
`
  return await runAdobeJsx('illustrator', documentCheck + script)
}

export async function photoshopInspectDocument(maxDepth = 6) {
  const depthLimit = Math.max(1, Math.min(10, maxDepth))
  const script = `
if (app.documents.length === 0) throw new Error("No active Photoshop document is open.");
var doc = app.activeDocument;
function walkLayers(container, depth) {
  var arr = [];
  for (var i = 0; i < container.layers.length; i++) {
    var lyr = container.layers[i];
    var isGroup = (lyr.typename === "LayerSet");
    var b = lyr.bounds;
    var info = {
      name: lyr.name,
      typename: lyr.typename,
      isGroup: isGroup,
      visible: Boolean(lyr.visible),
      opacity: Math.round(lyr.opacity),
      blendMode: String(lyr.blendMode),
      bounds: b ? [b[0].as("px"), b[1].as("px"), b[2].as("px"), b[3].as("px")] : null
    };
    if (!isGroup && lyr.kind === LayerKind.TEXT) {
      try { info.text = String(lyr.textItem.contents || "").slice(0, 200); } catch (e) {}
    }
    if (isGroup && depth < ${depthLimit}) {
      info.children = walkLayers(lyr, depth + 1);
    }
    arr.push(info);
  }
  return arr;
}
result = {
  name: doc.name,
  widthPx: Math.round(doc.width.as("px")),
  heightPx: Math.round(doc.height.as("px")),
  resolution: doc.resolution,
  mode: String(doc.mode),
  activeLayer: doc.activeLayer ? doc.activeLayer.name : null,
  layers: walkLayers(doc, 0)
};
`
  return await runAdobeJsx('photoshop', script)
}

export async function photoshopModifyLayers(args: Record<string, unknown>, documentCheck = '') {
  const action = String(args.action || 'set_properties')
  const payloadJson = JSON.stringify(args)
  const script = `
if (app.documents.length === 0) throw new Error("No active Photoshop document is open.");
var doc = app.activeDocument;
var cfg = ${payloadJson};
function findLayerByName(container, target) {
  for (var i = 0; i < container.layers.length; i++) {
    var l = container.layers[i];
    if (l.name === target) return l;
    if (l.typename === "LayerSet") {
      var found = findLayerByName(l, target);
      if (found) return found;
    }
  }
  return null;
}

if ("${escapeForJsxString(action)}" === "create_layer") {
  var nl = doc.artLayers.add();
  nl.name = cfg.layer_name ? String(cfg.layer_name) : "Aritsia Layer";
  if (cfg.opacity !== undefined) nl.opacity = Number(cfg.opacity);
  if (cfg.visible !== undefined) nl.visible = Boolean(cfg.visible);
  result = { action: "create_layer", layerName: nl.name };
} else {
  var target = cfg.layer_name ? findLayerByName(doc, String(cfg.layer_name)) : doc.activeLayer;
  if (!target) throw new Error("Layer not found: " + String(cfg.layer_name || ""));
  doc.activeLayer = target;
  if ("${escapeForJsxString(action)}" === "set_properties") {
    if (cfg.new_name) target.name = String(cfg.new_name);
    if (cfg.visible !== undefined) target.visible = Boolean(cfg.visible);
    if (cfg.opacity !== undefined) target.opacity = Number(cfg.opacity);
    if (cfg.blend_mode && BlendMode[String(cfg.blend_mode).toUpperCase()]) {
      target.blendMode = BlendMode[String(cfg.blend_mode).toUpperCase()];
    }
    result = { action: "set_properties", layerName: target.name, visible: target.visible, opacity: target.opacity };
  } else if ("${escapeForJsxString(action)}" === "gaussian_blur") {
    target.applyGaussianBlur(Number(cfg.radius || 4));
    result = { action: "gaussian_blur", layerName: target.name, radius: Number(cfg.radius || 4) };
  } else if ("${escapeForJsxString(action)}" === "brightness_contrast") {
    target.adjustBrightnessContrast(Number(cfg.brightness || 0), Number(cfg.contrast || 0));
    result = { action: "brightness_contrast", layerName: target.name };
  } else if ("${escapeForJsxString(action)}" === "hue_saturation") {
    var desc = new ActionDescriptor();
    desc.putBoolean(charIDToTypeID("Clrz"), false);
    var list = new ActionList();
    var adj = new ActionDescriptor();
    adj.putInteger(charIDToTypeID("H   "), Number(cfg.hue || 0));
    adj.putInteger(charIDToTypeID("Strt"), Number(cfg.saturation || 0));
    adj.putInteger(charIDToTypeID("Lght"), Number(cfg.lightness || 0));
    list.putObject(charIDToTypeID("Hst2"), adj);
    desc.putList(charIDToTypeID("Adjs"), list);
    executeAction(charIDToTypeID("HStr"), desc, DialogModes.NO);
    result = { action: "hue_saturation", layerName: target.name };
  } else {
    throw new Error("Unsupported Photoshop action: " + "${escapeForJsxString(action)}");
  }
}
`
  return await runAdobeJsx('photoshop', documentCheck + script)
}

export async function adobePlaceImage(
  app: AdobeAppTarget,
  imagePath: string,
  layerName?: string,
  fitCanvas = true,
  documentCheck = ''
) {
  if (!fs.existsSync(imagePath)) {
    return { ok: false, data: null, error: `Image file not found: ${imagePath}` }
  }
  if (app === 'after_effects' || app === 'premiere_pro') {
    return runAdobeJsx(app, documentCheck + insertImageScript(app, imagePath, layerName || path.parse(imagePath).name, fitCanvas), 45000)
  }
  const jsxFile = escapeForJsxString(imagePath.replace(/\\/g, '/'))
  const safeName = escapeForJsxString(layerName || path.basename(imagePath, path.extname(imagePath)))

  const script =
    app === 'photoshop'
      ? `
if (app.documents.length === 0) throw new Error("No active Photoshop document is open.");
var doc = app.activeDocument;
var f = new File("${jsxFile}");
var idPlc = charIDToTypeID("Plc ");
var desc = new ActionDescriptor();
desc.putPath(charIDToTypeID("null"), f);
desc.putEnumerated(charIDToTypeID("FTcs"), charIDToTypeID("QCSt"), charIDToTypeID("Qcsa"));
executeAction(idPlc, desc, DialogModes.NO);
var lyr = doc.activeLayer;
lyr.name = "${safeName}";
if (${fitCanvas ? 'true' : 'false'}) {
  var b = lyr.bounds;
  var lw = b[2].as("px") - b[0].as("px");
  var lh = b[3].as("px") - b[1].as("px");
  if (lw > 0 && lh > 0) {
    var scaleX = (doc.width.as("px") / lw) * 100;
    var scaleY = (doc.height.as("px") / lh) * 100;
    var scale = Math.min(scaleX, scaleY);
    lyr.resize(scale, scale, AnchorPosition.MIDDLECENTER);
  }
}
result = { placed: true, layerName: lyr.name, docName: doc.name };
`
      : `
if (app.documents.length === 0) throw new Error("No active Illustrator document is open.");
var doc = app.activeDocument;
var placed = doc.activeLayer.placedItems.add();
placed.file = new File("${jsxFile}");
placed.name = "${safeName}";
if (${fitCanvas ? 'true' : 'false'}) {
  var ab = doc.artboards[doc.artboards.getActiveArtboardIndex()].artboardRect;
  var abW = Math.abs(ab[2] - ab[0]);
  var abH = Math.abs(ab[1] - ab[3]);
  if (placed.width > 0 && placed.height > 0) {
    var ratio = Math.min(abW / placed.width, abH / placed.height);
    placed.width = placed.width * ratio;
    placed.height = placed.height * ratio;
  }
  placed.position = [ab[0], ab[1]];
}
result = { placed: true, itemName: placed.name, docName: doc.name };
`

  return await runAdobeJsx(app, documentCheck + script, 45_000)
}
