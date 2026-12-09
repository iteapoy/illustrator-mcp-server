import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { executeToolJsx } from '../tool-executor.js';
import { WRITE_ANNOTATIONS } from './shared.js';

const jsxCode = `
function cutLinePaths(item) {
  if (item.typename === "PathItem") {
    if (!item.closed || item.guides || item.clipping) throw new Error("Cut lines need closed artwork paths, not guides or clipping paths");
    return [item];
  }
  if (item.typename !== "CompoundPathItem" && item.typename !== "GroupItem") {
    throw new Error("The expanded contour contains non-path artwork");
  }
  var paths = [];
  var children = item.typename === "CompoundPathItem" ? item.pathItems : item.pageItems;
  for (var i = 0; i < children.length; i++) {
    if (children[i].parent == item) paths = paths.concat(cutLinePaths(children[i]));
  }
  if (!paths.length) throw new Error("The contour contains no closed artwork paths");
  return paths;
}

function cutLineCopyGeometry(sources, compoundSource, layer, fillColor) {
  var parent = compoundSource ? layer.compoundPathItems.add() : layer;
  for (var i = sources.length - 1; i >= 0; i--) {
    var source = sources[i], points = source.pathPoints, anchors = [];
    for (var j = 0; j < points.length; j++) anchors.push(points[j].anchor);
    var path = parent.pathItems.add();
    path.setEntirePath(anchors);
    path.closed = true;
    for (var j = 0; j < points.length; j++) {
      var point = path.pathPoints[j];
      point.pointType = points[j].pointType;
      point.leftDirection = points[j].leftDirection;
      point.rightDirection = points[j].rightDirection;
    }
    path.evenodd = source.evenodd;
    path.polarity = source.polarity;
    path.filled = true;
    path.fillColor = fillColor;
    path.stroked = false;
  }
  return compoundSource ? parent : path;
}

function cutLineStrokeColor(doc, spotName) {
  if (spotName) {
    var swatch;
    try { swatch = doc.swatches.getByName(spotName); } catch (missing) {}
    if (!swatch || swatch.color.typename !== "SpotColor" || swatch.color.spot.colorType !== ColorModel.SPOT) {
      throw new Error("Spot-color swatch not found: " + spotName);
    }
    var spot = new SpotColor();
    spot.spot = swatch.color.spot;
    spot.tint = 100;
    return spot;
  }
  if (doc.documentColorSpace === DocumentColorSpace.CMYK) {
    var cmyk = new CMYKColor();
    cmyk.cyan = 0; cmyk.magenta = 100; cmyk.yellow = 0; cmyk.black = 0;
    return cmyk;
  }
  var rgb = new RGBColor();
  rgb.red = 255; rgb.green = 0; rgb.blue = 255;
  return rgb;
}

function createCutLines(doc, p) {
  var previousSelection = doc.selection;
  var previousLayer = doc.activeLayer;
  var previousCoordinates = app.coordinateSystem;
  var sources = [], warnings = [], staged = [], moved = [];
  var temporaryLayer = null, outputLayer = null, createdLayer = false;
  var scale = Number(doc.scaleFactor) || 1;
  var offsetPt = p.offset_mm * (72 / 25.4);
  var offset = offsetPt / scale;
  var step = "validate";
  try {
    if (!(offset > 0) || !isFinite(offset)) throw new Error("The offset is outside Illustrator's numeric range");
    app.coordinateSystem = CoordinateSystem.DOCUMENTCOORDINATESYSTEM;
    var count = p.uuids ? p.uuids.length : (previousSelection ? previousSelection.length : 0);
    if (!count) throw new Error("Select at least one closed contour or pass its UUID");
    for (var i = 0; i < count; i++) {
      var item = p.uuids ? findItemByUUID(p.uuids[i]) : previousSelection[i];
      if (!item || (item.typename !== "PathItem" && item.typename !== "CompoundPathItem") ||
          (item.typename === "PathItem" && item.parent.typename === "CompoundPathItem") ||
          isItemEffectivelyLocked(item) || !isItemEffectivelyVisible(item)) {
        throw new Error("Target " + (i + 1) + " must be a visible, unlocked closed path or a complete compound path");
      }
      for (var j = 0; j < sources.length; j++) {
        if (sources[j].item == item) throw new Error("Each contour must be supplied only once");
      }
      var bounds = item.geometricBounds;
      if (!(bounds[2] > bounds[0] && bounds[1] > bounds[3])) throw new Error("The contour has zero area");
      sources.push({ item: item, bounds: bounds, paths: cutLinePaths(item) });
    }
    var match = resolveTopLevelLayer(doc, p.layer_name, warnings);
    outputLayer = match ? match.layer : null;
    if (outputLayer && (outputLayer.locked || !outputLayer.visible)) throw new Error("Cut line layer is locked or hidden: " + p.layer_name);
    var color = cutLineStrokeColor(doc, p.spot_swatch);

    step = "offset";
    temporaryLayer = doc.layers.add();
    var fill = new GrayColor();
    fill.gray = 0;
    var effect = '<LiveEffect name="Adobe Offset Path"><Dict data="R mlim 4 R ofst ' +
      offset + ' I jntp ' + p.join_value + ' "/></LiveEffect>';
    for (var s = 0; s < sources.length; s++) {
      var shape = sources[s];
      var base = cutLineCopyGeometry(shape.paths, shape.item.typename === "CompoundPathItem", temporaryLayer, fill);
      doc.selection = [base];
      if (doc.selection.length !== 1 || doc.selection[0] != base) throw new Error("Could not select the temporary contour");
      base.applyEffect(effect);
      app.redraw();
      app.executeMenuCommand("expandStyle");
      var selection = doc.selection;
      if (!selection || selection.length !== 1 || selection[0].parent != temporaryLayer) {
        throw new Error("Illustrator did not return one expanded contour in the temporary layer");
      }
      var output = selection[0];
      var box = output.geometricBounds;
      if (!(box[0] < shape.bounds[0] && box[1] > shape.bounds[1] && box[2] > shape.bounds[2] && box[3] < shape.bounds[3])) {
        throw new Error("Illustrator did not expand the contour outward on all sides");
      }
      var expanded = cutLinePaths(output);
      for (var k = 0; k < expanded.length; k++) {
        var path = expanded[k];
        path.filled = false;
        path.stroked = true;
        path.strokeColor = color;
        path.strokeWidth = 0.25 / scale;
      }
      output.name = p.layer_name + (shape.item.name ? " - " + shape.item.name : " " + (s + 1));
      var uuid = ensureUUID(output);
      if (!uuid) throw new Error("Could not assign an ID to the expanded contour");
      staged.push({ item: output, uuid: uuid, paths: expanded.length, bounds: box });
    }

    step = "move_to_layer";
    if (!outputLayer) {
      outputLayer = doc.layers.add();
      createdLayer = true;
      outputLayer.name = p.layer_name;
    }
    var results = [];
    for (var r = 0; r < staged.length; r++) {
      var tracked = staged[r];
      moved.push(tracked.item);
      tracked.item.move(outputLayer, ElementPlacement.PLACEATEND);
      results.push({ uuid: tracked.uuid, name: tracked.item.name, type: tracked.item.typename,
        path_count: tracked.paths, geometric_bounds: tracked.bounds });
    }
    return { success: true, offset_mm: p.offset_mm, offset_pt: offsetPt, layer_name: outputLayer.name,
      document_scale_factor: scale, cut_lines: results, warnings: warnings };
  } catch (e) {
    if (createdLayer) {
      try { outputLayer.remove(); } catch (restoreLayerError) { warnings.push("Could not remove the incomplete cut line layer"); }
    } else {
      for (var m = moved.length - 1; m >= 0; m--) {
        try { moved[m].remove(); } catch (restorePathError) { warnings.push("Could not remove an incomplete cut line"); }
      }
    }
    return { error: true, stage: step, message: e.message, warnings: warnings };
  } finally {
    if (temporaryLayer) {
      try { temporaryLayer.remove(); } catch (cleanupError) { warnings.push("Could not remove the temporary contour layer"); }
      try { doc.activeLayer = previousLayer; } catch (restoreLayerError) { warnings.push("Could not restore the original active layer"); }
      try { doc.selection = previousSelection; } catch (restoreSelectionError) { warnings.push("Could not restore the original selection"); }
    }
    app.coordinateSystem = previousCoordinates;
  }
}

var problem = preflightChecks();
if (problem) {
  writeResultFile(RESULT_PATH, problem);
} else {
  try {
    writeResultFile(RESULT_PATH, createCutLines(app.activeDocument, readParamsFile(PARAMS_PATH)));
  } catch (e) {
    writeResultFile(RESULT_PATH, { error: true, message: e.message, line: e.line });
  }
}
`;

const joinValues = { round: 0, bevel: 1, miter: 2 } as const;

export function register(server: McpServer): void {
  server.registerTool('create_cut_line', {
    description: 'Offset each selected closed contour outward by a physical distance in millimeters and create separate expanded, stroke-only cut lines. Accepts paths and compound paths, preserves source artwork, and keeps any holes retained by Illustrator’s offset. Merge shapes first if a single outline is needed.',
    inputSchema: {
      offset_mm: z.number().positive().describe('Outward offset in millimeters'),
      uuids: z.array(z.string().min(1)).min(1).optional().describe('Contour UUIDs; defaults to the current Illustrator selection'),
      layer_name: z.string().optional().describe('Top-level output layer, defaults to CutContour'),
      corner_join: z.enum(['round', 'bevel', 'miter']).optional().describe('Corner join, defaults to round'),
      spot_swatch: z.string().trim().min(1).optional().describe('Existing spot-color swatch for the cut line. Defaults to process magenta'),
    },
    annotations: WRITE_ANNOTATIONS,
  }, async (params) => executeToolJsx(jsxCode, {
    ...params,
    layer_name: params.layer_name?.trim() || 'CutContour',
    join_value: joinValues[params.corner_join ?? 'round'],
  }, { activate: true, heavy: true }));
}
