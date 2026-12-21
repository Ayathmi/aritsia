/**
 * Native After Effects equivalents of common Motion workflows. The generated
 * fragments run inside an ExtendScript host, so all code inside them is ES3.
 */
function value(args: Record<string, unknown>, key: string, defaultValue: number, integer = false) {
  const raw = args[key] ?? defaultValue
  if (typeof raw !== 'number' || !Number.isFinite(raw) || (integer && !Number.isSafeInteger(raw))) {
    throw new Error(`${key} must be ${integer ? 'an integer' : 'a number'}`)
  }
  return raw
}

const layers = `
var layers = comp.selectedLayers;
if (!layers.length) throw new Error("Select layers in the active composition.");
for (var index = 0; index < layers.length; index++) {
  if (layers[index].locked) throw new Error("Unlock layer: " + layers[index].name);
}`

const keys = `
var properties = comp.selectedProperties;
var selected = [];
for (var i = 0; i < properties.length; i++) {
  var prop = properties[i];
  if (prop.propertyType !== PropertyType.PROPERTY) continue;
  var indexes = prop.selectedKeys;
  for (var j = 0; j < indexes.length; j++) {
    selected.push({ property: prop, key: indexes[j] });
  }
}
if (!selected.length) throw new Error("Select keyframes in the active composition.");`

function ease(args: Record<string, unknown>): string {
  const incoming = value(args, 'inInfluence', 66.67)
  const outgoing = value(args, 'outInfluence', 66.67)
  if ([incoming, outgoing].some((n) => n < 0.1 || n > 100)) throw new Error('Ease influence must be 0.1 to 100')
  return `${keys}
var bezier = KeyframeInterpolationType.BEZIER;
for (var i = 0; i < selected.length; i++) {
  var p = selected[i].property;
  if (!p.isInterpolationTypeValid(bezier)) throw new Error("Bezier interpolation unavailable for " + p.name);
}
for (var i = 0; i < selected.length; i++) {
  var p = selected[i].property, key = selected[i].key;
  var type = p.propertyValueType;
  // Position (spatial) needs one speed even though its value has multiple dimensions.
  var dimensions = type === PropertyValueType.ThreeD ? 3 : type === PropertyValueType.TwoD ? 2 : 1;
  var incoming = [], outgoing = [];
  for (var d = 0; d < dimensions; d++) {
    incoming.push(new KeyframeEase(0, ${incoming}));
    outgoing.push(new KeyframeEase(0, ${outgoing}));
  }
  p.setInterpolationTypeAtKey(key, bezier, bezier);
  p.setTemporalEaseAtKey(key, incoming, outgoing);
}
return { keyframes: selected.length, inInfluence: ${incoming}, outInfluence: ${outgoing} };`
}

const anchors = [
  'top_left', 'top', 'top_right',
  'left', 'center', 'right',
  'bottom_left', 'bottom', 'bottom_right'
]

function anchor(args: Record<string, unknown>): string {
  const point = String(args.anchor ?? 'center')
  const slot = anchors.indexOf(point)
  if (slot < 0) throw new Error('Invalid anchor position')
  return `${layers}
function setAtTime(prop, v) {
  if (prop.numKeys) prop.setValueAtTime(comp.time, v);
  else prop.setValue(v);
}
var edits = [];
for (var i = 0; i < layers.length; i++) {
  var layer = layers[i];
  if (!(layer instanceof AVLayer) || layer.threeDLayer) throw new Error("Anchor requires 2D AV layers.");
  var transform = layer.property("ADBE Transform Group");
  var a = transform.property("ADBE Anchor Point");
  var p = transform.property("ADBE Position");
  var px = p.dimensionsSeparated ? p.getSeparationFollower(0) : p;
  var py = p.dimensionsSeparated ? p.getSeparationFollower(1) : p;
  if (a.expressionEnabled || px.expressionEnabled || py.expressionEnabled)
    throw new Error("Disable anchor or position expressions on " + layer.name);
  var rect = layer.sourceRectAtTime(comp.time, false);
  var target = [rect.left + rect.width * ${(slot % 3) / 2}, rect.top + rect.height * ${Math.floor(slot / 3) / 2}];
  var old = a.value;
  var scale = transform.property("ADBE Scale").value;
  var angle = transform.property("ADBE Rotate Z").value * Math.PI / 180;
  var dx = (target[0] - old[0]) * scale[0] / 100;
  var dy = (target[1] - old[1]) * scale[1] / 100;
  var x = (p.dimensionsSeparated ? px.value : p.value[0]) + dx * Math.cos(angle) - dy * Math.sin(angle);
  var y = (p.dimensionsSeparated ? py.value : p.value[1]) + dx * Math.sin(angle) + dy * Math.cos(angle);
  edits.push({ a: a, target: target, p: p, px: px, py: py, x: x, y: y });
}
for (var i = 0; i < edits.length; i++) {
  var edit = edits[i];
  setAtTime(edit.a, edit.target);
  if (edit.p.dimensionsSeparated) {
    setAtTime(edit.px, edit.x);
    setAtTime(edit.py, edit.y);
  } else setAtTime(edit.p, [edit.x, edit.y]);
}
return { layers: edits.length, anchor: "${point}", time: comp.time };`
}

const clone = `${keys}
// Inserting earlier keys can re-index every selected key. Snapshot all properties first.
var earliest = Infinity;
for (var i = 0; i < selected.length; i++) {
  var item = selected[i], p = item.property, k = item.key;
  item.time = p.keyTime(k);
  earliest = Math.min(earliest, item.time);
  item.value = p.keyValue(k);
  item.inType = p.keyInInterpolationType(k);
  item.outType = p.keyOutInterpolationType(k);
  if (item.inType === KeyframeInterpolationType.BEZIER || item.outType === KeyframeInterpolationType.BEZIER) {
    item.easeIn = p.keyInTemporalEase(k);
    item.easeOut = p.keyOutTemporalEase(k);
  }
  if (p.isSpatial) {
    item.tangentIn = p.keyInSpatialTangent(k);
    item.tangentOut = p.keyOutSpatialTangent(k);
  }
}
for (var i = 0; i < selected.length; i++) {
  var item = selected[i], p = item.property;
  var time = comp.time + (item.time - earliest);
  p.setValueAtTime(time, item.value);
  var key = p.nearestKeyIndex(time);
  if (item.easeIn) p.setTemporalEaseAtKey(key, item.easeIn, item.easeOut);
  p.setInterpolationTypeAtKey(key, item.inType, item.outType);
  if (p.isSpatial) p.setSpatialTangentsAtKey(key, item.tangentIn, item.tangentOut);
}
return { keyframes: selected.length, sourceTime: earliest, destinationTime: comp.time };`

function motionBody(action: string, args: Record<string, unknown>): string {
  switch (action) {
    case 'motion_ease': return ease(args)
    case 'motion_anchor': return anchor(args)
    case 'motion_clone': return clone
    case 'motion_stagger': {
      const frames = value(args, 'frames', 2, true)
      return `${layers}
for (var i = 1; i < layers.length; i++) layers[i].startTime += i * ${frames} * comp.frameDuration;
return { layers: layers.length, shifted: layers.length - 1, frames: ${frames} };`
    }
    case 'motion_echo': {
      const frames = value(args, 'frames', 0, true)
      const count = value(args, 'count', 1, true)
      if (count < 1) throw new Error('count must be positive')
      return `${layers}
for (var i = 0; i < layers.length; i++) {
  var source = layers[i];
  for (var j = 1; j <= ${count}; j++) {
    var copy = source.duplicate();
    copy.startTime = source.startTime + j * ${frames} * comp.frameDuration;
  }
}
return { layers: layers.length, copies: layers.length * ${count}, frames: ${frames} };`
    }
    default: throw new Error('Unknown motion operation: ' + action)
  }
}

export function buildMotionScript(action: string, args: Record<string, unknown>): string {
  const body = motionBody(action, args)
  return `
result = (function () {
  var comp = app.project.activeItem;
  if (!(comp instanceof CompItem)) throw new Error("Open a composition in After Effects.");
  app.beginUndoGroup("Aritsia · ${action}");
  try {
    ${body}
  } finally {
    app.endUndoGroup();
  }
})();
result.action = "${action}";`
}
