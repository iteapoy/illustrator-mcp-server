import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { executeJsx, TIMEOUT_HEAVY } from '../../executor/jsx-runner.js';
import { executeToolJsx, formatToolResult } from '../tool-executor.js';
import { DESTRUCTIVE_ANNOTATIONS, READ_ANNOTATIONS, WRITE_ANNOTATIONS } from './shared.js';

const jsxCode = String.raw`
function patternSwatch(doc, name) {
  try { return doc.swatches.getByName(name); } catch (e) { return null; }
}

function readTileSvg(file) {
  file.encoding = "UTF-8";
  if (!file.open("r")) throw new Error("Could not read the exported SVG tile");
  try { return file.read(); } finally { file.close(); }
}

// Illustrator imports SVG patterns as native PatternColors. Copying the
// carrier path to the original document brings its pattern swatch with it.
function createPattern(doc, p) {
  if (p.artboard_index >= doc.artboards.length) throw new Error("Artboard index is out of range");
  if (patternSwatch(doc, p.name)) throw new Error("A swatch named '" + p.name + "' already exists");
  var rect = doc.artboards[p.artboard_index].artboardRect;
  var width = rect[2] - rect[0], height = rect[1] - rect[3];
  var previousArtboard = doc.artboards.getActiveArtboardIndex();
  var sourceDoc = null, carrier = null, imported = null, incomingName = null;
  var stage = "export_tile";
  try {
    var options = new ExportOptionsSVG();
    options.preserveEditability = false;
    options.embedRasterImages = true;
    options.fontSubsetting = SVGFontSubsetting.None;
    options.fontType = SVGFontType.OUTLINEFONT;
    options.cssProperties = SVGCSSPropertyLocation.PRESENTATIONATTRIBUTES;
    options.documentEncoding = SVGDocumentEncoding.UTF8;
    options.coordinatePrecision = 5;
    options.saveMultipleArtboards = true;
    options.artboardRange = String(p.artboard_index + 1);
    options.artBoardClipping = true;
    var folder = new Folder(p.temp_dir);
    if (!folder.exists && !folder.create()) throw new Error("Could not create the temporary tile directory");
    doc.artboards.setActiveArtboardIndex(p.artboard_index);
    doc.exportFile(new File(folder.fsName + "/tile.svg"), ExportType.SVG, options);
    var files = [];
    for (var attempt = 0; attempt < 20; attempt++) {
      files = folder.getFiles("tile*.svg");
      if (files.length === 1 && files[0].length > 0) break;
      $.sleep(100);
    }
    if (files.length !== 1) throw new Error("Illustrator did not export exactly one SVG tile");
    var raw = readTileSvg(files[0]);
    var root = raw.match(/<svg\b([^>]*)>([\s\S]*)<\/svg>\s*$/i);
    var viewBox = root && root[1].match(/\bviewBox\s*=\s*["']([^"']+)["']/i);
    var box = viewBox && viewBox[1].replace(/^\s+|\s+$/g, "").split(/[\s,]+/);
    if (!box || box.length !== 4 || !isFinite(Number(box[0])) || !isFinite(Number(box[1])) ||
        Math.abs(Number(box[2]) - width) > 0.01 || Math.abs(Number(box[3]) - height) > 0.01 ||
        !(Number(box[2]) > 0) || !(Number(box[3]) > 0)) {
      throw new Error("The exported SVG viewport does not match the source artboard");
    }
    var size = ' width="' + width + '" height="' + height + '"';
    var id = p.pattern_id;
    var wrapped = new File(folder.fsName + "/pattern.svg");
    wrapped.encoding = "UTF-8";
    if (!wrapped.open("w")) throw new Error("Could not write the temporary pattern SVG");
    try {
      // Artboard SVG export retains crossing geometry; clip it before repeating.
      // Illustrator imports pattern contents in Y-up coordinates (verified on 25.2.1).
      var transform = 'matrix(1 0 0 -1 ' + (-Number(box[0])) + ' ' + (height + Number(box[1])) + ')';
      var namespaces = root[1].match(/\bxmlns:[\w.-]+\s*=\s*(?:"[^"]*"|'[^']*')/g) || [];
      var ok = wrapped.write('<svg xmlns="http://www.w3.org/2000/svg" ' + namespaces.join(" ") + size +
        ' viewBox="0 0 ' + width + ' ' + height + '" xml:space="preserve">' +
        '<defs><clipPath id="' + id + '-clip"><rect' + size + '/></clipPath>' +
        '<pattern id="' + id + '"' + size + ' patternUnits="userSpaceOnUse">' +
        '<g clip-path="url(#' + id + '-clip)"><g transform="' + transform + '">' +
        root[2] + '</g></g></pattern></defs>' +
        '<rect' + size + ' fill="url(#' + id + ')"/></svg>');
      if (!ok) throw new Error("Could not write the temporary pattern SVG");
    } finally {
      wrapped.close();
    }

    stage = "import_pattern";
    sourceDoc = app.open(wrapped);
    if (sourceDoc.pathItems.length !== 1 || sourceDoc.pathItems[0].fillColor.typename !== "PatternColor") {
      throw new Error("Illustrator did not import the tile as a native pattern");
    }
    // Choose a layer that is writable without changing the document's existing layers.
    var sourceCarrier = sourceDoc.pathItems[0];
    var sourceName = sourceCarrier.fillColor.pattern.name;
    if (patternSwatch(doc, sourceName)) throw new Error("The temporary pattern name conflicts with a destination swatch");
    incomingName = sourceName;
    var layers = doc.layers, layer = null;
    for (var li = 0; li < layers.length; li++) {
      if (!layers[li].locked && layers[li].visible) { layer = layers[li]; break; }
    }
    if (!layer) throw new Error("The document has no visible, unlocked layer to import the pattern through");
    carrier = sourceCarrier.duplicate(layer, ElementPlacement.PLACEATBEGINNING);
    imported = carrier.fillColor.pattern;
    if (imported.name !== incomingName) throw new Error("Illustrator changed the temporary pattern name when copying the tile");
    imported.name = p.name;
    carrier.remove();
    carrier = null;
    var swatch = patternSwatch(doc, p.name);
    if (!swatch || swatch.color.typename !== "PatternColor" || swatch.color.pattern.name !== p.name) {
      throw new Error("Could not verify the new pattern swatch in the destination document");
    }
    var result = { success: true, name: swatch.name, artboard_index: p.artboard_index, tile_width: width, tile_height: height };
    if (doc.documentColorSpace === DocumentColorSpace.CMYK) {
      result.warnings = ["The tile is imported through SVG; original CMYK and spot-color separations are not preserved."];
    }
    return result;
  } catch (e) {
    var warnings = [];
    if (carrier) {
      try { carrier.remove(); } catch (removeError) { warnings.push("Could not remove the temporary carrier path"); }
    }
    try {
      var pattern = null;
      if (incomingName !== null) {
        try { pattern = doc.patterns.getByName(incomingName); } catch (missing) {}
      }
      if (!pattern && imported && imported.name === p.name) pattern = imported;
      if (pattern) pattern.remove();
    } catch (removePatternError) { warnings.push("Could not remove the incomplete pattern swatch"); }
    return { error: true, stage: stage, message: e.message, warnings: warnings };
  } finally {
    try {
      if (sourceDoc) sourceDoc.close(SaveOptions.DONOTSAVECHANGES);
    } finally {
      app.activeDocument = doc;
      doc.artboards.setActiveArtboardIndex(previousArtboard);
    }
  }
}

function resolvePatternTargets(uuids) {
  var targets = [], failed = [], seen = {};
  for (var i = 0; i < uuids.length; i++) {
    var uuid = uuids[i];
    if (seen["id:" + uuid]) continue;
    seen["id:" + uuid] = true;
    var item = findItemByUUID(uuid);
    var path = item && (item.typename === "CompoundPathItem" ? item.pathItems[0] : item);
    if (!path || path.typename !== "PathItem" || path.guides || path.clipping ||
        isItemEffectivelyLocked(item) || !isItemEffectivelyVisible(item)) {
      failed.push({ uuid: uuid, message: "Target must be a visible, unlocked artwork path or compound path" });
    } else {
      targets.push({ uuid: uuid, path: path });
    }
  }
  return { targets: targets, failed: failed };
}

function fillPatternTargets(swatch, targets) {
  var failed = [];
  var applied = [];
  for (var j = 0; j < targets.length; j++) {
    var target = targets[j];
    var originalFill = null, wasFilled = false;
    try {
      originalFill = target.path.fillColor;
      wasFilled = target.path.filled;
      target.path.fillColor = swatch.color;
      target.path.filled = true;
      var actual = target.path.fillColor;
      if (!target.path.filled || actual.typename !== "PatternColor" || actual.pattern.name !== swatch.color.pattern.name) {
        throw new Error("Illustrator did not retain the pattern fill");
      }
      applied.push(target.uuid);
    } catch (e) {
      var failure = { uuid: target.uuid, message: e.message };
      if (originalFill) {
        try {
          target.path.fillColor = originalFill;
          target.path.filled = wasFilled;
        } catch (restoreError) { failure.restore_failed = true; }
      }
      failed.push(failure);
    }
  }
  return { success: failed.length === 0, name: swatch.name, applied: applied, failed: failed };
}

function applyPattern(doc, p) {
  var swatch = patternSwatch(doc, p.name);
  if (!swatch || swatch.color.typename !== "PatternColor") throw new Error("Pattern swatch not found: " + p.name);
  var resolved = resolvePatternTargets(p.uuids);
  if (resolved.failed.length) return { success: false, name: p.name, applied: [], failed: resolved.failed };
  return fillPatternTargets(swatch, resolved.targets);
}

function createAndApplyPatterns(doc, jobs) {
  var results = [], ready = [], targetJobs = {};
  for (var i = 0; i < jobs.length; i++) {
    var job = jobs[i];
    var result = { name: job.name, artboard_index: job.artboard_index, success: false,
      created: false, stage: "validate_targets", applied: [], failed: [] };
    results.push(result);
    try {
      var resolved = resolvePatternTargets(job.uuids);
      result.failed = resolved.failed;
      if (result.failed.length) continue;
      ready.push({ job: job, result: result, targets: resolved.targets });
      for (var t = 0; t < resolved.targets.length; t++) {
        var target = resolved.targets[t];
        var owner = target.path.parent;
        var fillOwner = owner.typename === "CompoundPathItem" ? owner : target.path;
        var key = "id:" + (fillOwner.uuid || target.uuid);
        var previous = targetJobs[key];
        if (!previous) {
          targetJobs[key] = { result: result, uuid: target.uuid };
        } else if (previous.result !== result) {
          var message = "Target shares its fill with an object assigned to another pattern job";
          result.failed.push({ uuid: target.uuid, message: message });
          previous.result.failed.push({ uuid: previous.uuid, message: message });
        }
      }
    } catch (e) {
      result.message = e.message;
    }
  }

  // Finish capturing all tiles before a new fill can change artwork on a source artboard.
  for (var c = 0; c < ready.length; c++) {
    var entry = ready[c], status = entry.result;
    if (status.failed.length || status.message) continue;
    status.stage = "create";
    try {
      var created = createPattern(doc, entry.job);
      if (created.warnings && created.warnings.length) status.warnings = created.warnings;
      if (!created.success) {
        status.stage = created.stage || status.stage;
        status.message = created.message;
        continue;
      }
      status.created = true;
      status.tile_width = created.tile_width;
      status.tile_height = created.tile_height;
    } catch (e) {
      status.message = e.message;
    }
  }

  var completed = 0;
  for (var a = 0; a < ready.length; a++) {
    var pending = ready[a], output = pending.result;
    if (!output.created) continue;
    output.stage = "apply";
    try {
      var applied = fillPatternTargets(patternSwatch(doc, output.name), pending.targets);
      output.applied = applied.applied;
      output.failed = applied.failed;
      output.success = applied.success;
      if (output.success) {
        delete output.stage;
        completed++;
      }
    } catch (e) {
      output.message = e.message;
    }
  }
  return { success: completed === jobs.length, completed: completed, results: results };
}

var problem = preflightChecks();
if (problem) {
  writeResultFile(RESULT_PATH, problem);
} else {
  try {
    var params = readParamsFile(PARAMS_PATH);
    var doc = app.activeDocument;
    if (params.operation === "create") {
      writeResultFile(RESULT_PATH, createPattern(doc, params));
    } else if (params.operation === "apply") {
      writeResultFile(RESULT_PATH, applyPattern(doc, params));
    } else if (params.operation === "create_apply_batch") {
      writeResultFile(RESULT_PATH, createAndApplyPatterns(doc, params.jobs));
    } else {
      var patterns = [];
      for (var i = 0; i < doc.swatches.length; i++) {
        var swatch = doc.swatches[i];
        if (swatch.color.typename === "PatternColor") patterns.push({ name: swatch.name });
      }
      writeResultFile(RESULT_PATH, { patterns: patterns });
    }
  } catch (e) {
    writeResultFile(RESULT_PATH, { error: true, message: e.message, line: e.line });
  }
}
`;

const swatchName = z.string().trim().min(1).describe('Exact pattern swatch name');
const sourceArtboard = z.number().int().nonnegative().describe('Zero-based index of the source tile artboard');
const targetUuids = z.array(z.string().min(1)).min(1).describe('UUIDs of target paths or compound paths');
const patternJob = z.object({ name: swatchName, artboard_index: sourceArtboard, uuids: targetUuids });

const patternJobs = z.array(patternJob).min(1).superRefine((jobs, ctx) => {
  const names = new Set<string>();
  const targets = new Set<string>();
  for (const [index, job] of jobs.entries()) {
    if (names.has(job.name)) {
      ctx.addIssue({ code: 'custom', path: [index, 'name'], message: 'Each job must have a distinct swatch name' });
    }
    names.add(job.name);
    for (const uuid of new Set(job.uuids)) {
      if (targets.has(uuid)) {
        ctx.addIssue({ code: 'custom', path: [index, 'uuids'], message: `Target ${uuid} is assigned to multiple jobs` });
      }
      targets.add(uuid);
    }
  }
}).describe('One source tile artboard, unique swatch name, and target path UUIDs per job');

export function register(server: McpServer): void {
  server.registerTool('create_pattern_swatch', {
    description: 'Create a native, reusable pattern swatch from a source artboard. The artboard bounds define one tile. Artwork goes through SVG export/import, and text in the tile is outlined. Existing swatches and source artwork are kept.',
    inputSchema: {
      name: swatchName,
      artboard_index: sourceArtboard,
    },
    annotations: WRITE_ANNOTATIONS,
  }, async (params) => {
    const tempDir = await mkdtemp(join(tmpdir(), 'illustrator-mcp-pattern-'));
    try {
      return await executeToolJsx(jsxCode, {
        ...params, operation: 'create', temp_dir: tempDir, pattern_id: `mcpTile${randomUUID().replaceAll('-', '')}`,
      }, { heavy: true });
    } finally {
      await rm(tempDir, { recursive: true, force: true }).catch(() => {});
    }
  });

  server.registerTool('list_pattern_swatches', {
    description: 'List the native pattern swatches in the active document.',
    inputSchema: {},
    annotations: READ_ANNOTATIONS,
  }, async () => executeToolJsx(jsxCode, { operation: 'list' }));

  server.registerTool('apply_pattern_swatch', {
    description: 'Apply a native pattern swatch as the fill of paths or compound paths. Create a rectangle for each output artboard if needed, then use illustrator_export action image with target artboard:all for batch output.',
    inputSchema: {
      name: swatchName,
      uuids: targetUuids,
    },
    annotations: DESTRUCTIVE_ANNOTATIONS,
  }, async (params) => executeToolJsx(jsxCode, { ...params, operation: 'apply' }));

  server.registerTool('batch_create_apply_pattern_swatches', {
    description: 'Create multiple native pattern swatches and fill their corresponding paths or compound paths in one Illustrator call. Results are reported in job order. Valid jobs continue when another job fails. New swatches and applied fills are kept on partial failure.',
    inputSchema: { jobs: patternJobs },
    annotations: DESTRUCTIVE_ANNOTATIONS,
  }, async ({ jobs }) => {
    const tempDir = await mkdtemp(join(tmpdir(), 'illustrator-mcp-pattern-'));
    try {
      const prepared = jobs.map((job, index) => ({
        ...job,
        temp_dir: join(tempDir, String(index)),
        pattern_id: `mcpTile${randomUUID().replaceAll('-', '')}`,
      }));
      // Each tile requires a separate SVG export/import inside the single JSX call.
      const timeout = Math.max(TIMEOUT_HEAVY, 10_000 * jobs.length);
      const result = await executeJsx(jsxCode, { operation: 'create_apply_batch', jobs: prepared }, { timeout });
      return formatToolResult(result);
    } finally {
      await rm(tempDir, { recursive: true, force: true }).catch(() => {});
    }
  });
}
