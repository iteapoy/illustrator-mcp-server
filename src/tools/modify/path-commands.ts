import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { randomUUID } from 'node:crypto';
import { writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { executeToolJsx } from '../tool-executor.js';
import { DESTRUCTIVE_ANNOTATIONS } from './shared.js';

const operations = {
  expand_appearance: {
    description: 'Run Illustrator Expand Appearance on the supplied artwork, converting supported live effects into editable objects.',
    command: 'expandStyle',
    minimum: 1,
  },
  join_paths: {
    description: 'Run Illustrator Join on open paths. One input is closed; multiple inputs are joined at their closest endpoints.',
    command: 'join',
    minimum: 1,
  },
  simplify_paths: {
    description: 'Run native Illustrator Simplify on paths or compound paths and report the anchor counts before and after.',
    command: '',
    minimum: 1,
  },
  make_live_repeat: {
    description: 'Make Illustrator’s native live grid, radial, or mirror repeat with the application’s current repeat settings.',
    command: '',
    minimum: 1,
  },
  outline_stroke: {
    description: 'Convert stroked paths to filled outlines using Illustrator Outline Stroke.',
    command: 'OffsetPath v22',
    minimum: 1,
  },
  make_compound_path: {
    description: 'Make a compound path from two or more selected paths.',
    command: 'compoundPath',
    minimum: 2,
  },
  release_compound_path: {
    description: 'Release one or more compound paths into separate paths.',
    command: 'noCompoundPath',
    minimum: 1,
  },
  pathfinder: {
    description: 'Apply a Pathfinder operation to paths and expand the result.',
    command: '',
    minimum: 2,
  },
  make_blend: {
    description: 'Make a blend using the document’s current Blend Options.',
    command: 'Path Blend Make',
    minimum: 2,
  },
  make_envelope: {
    description: 'Make an envelope from the topmost object in the selection.',
    command: 'Make Envelope',
    minimum: 2,
  },
} as const;

const pathfinderCommands = {
  unite: 'Live Pathfinder Add',
  minus_front: 'Live Pathfinder Subtract',
  intersect: 'Live Pathfinder Intersect',
  exclude: 'Live Pathfinder Exclude',
} as const;

const repeatCommands = {
  grid: ['Make Grid Repeat', 'GridRepeatItem', 'gridRepeatItems'],
  radial: ['Make Radial Repeat', 'RadialRepeatItem', 'radialRepeatItems'],
  mirror: ['Make Symmetry Repeat', 'SymmetryRepeatItem', 'symmetryRepeatItems'],
} as const;

const jsx = `
function simplifyAnchorCount(item) {
  if (item.typename === "PathItem") return item.pathPoints.length;
  if (item.typename !== "CompoundPathItem") throw new Error("Simplify requires paths or compound paths");
  var count = 0;
  for (var i = 0; i < item.pathItems.length; i++) count += item.pathItems[i].pathPoints.length;
  return count;
}

var problem = preflightChecks();
if (problem) {
  writeResultFile(RESULT_PATH, problem);
} else {
  var doc = app.activeDocument;
  var previousSelection = doc.selection;
  try {
    var p = readParamsFile(PARAMS_PATH);
    if (p.uuids.length < p.minimum) throw new Error("Too few objects for this operation");
    var seen = {};
    var items = [];
    var before = 0;
    var previousRepeatIds = {};
    var previousLayer = doc.activeLayer;
    if (p.operation === "make_live_repeat") {
      var existing = doc[p.repeat_collection];
      if (!existing) throw new Error("This Illustrator version does not expose live repeats");
      for (var a = 0; a < existing.length; a++) previousRepeatIds["id:" + existing[a].uuid] = true;
    }
    for (var i = 0; i < p.uuids.length; i++) {
      var item = findItemByUUID(p.uuids[i]);
      if (!item || isItemEffectivelyLocked(item) || !isItemEffectivelyVisible(item)) {
        throw new Error("Object is missing, locked, or hidden: " + p.uuids[i]);
      }
      if (seen["uuid:" + p.uuids[i]]) throw new Error("Object UUIDs must be distinct");
      seen["uuid:" + p.uuids[i]] = true;
      if (p.operation === "release_compound_path" && item.typename !== "CompoundPathItem") {
        throw new Error("All targets must be compound paths");
      }
      if (p.operation === "make_compound_path" && item.typename !== "PathItem") {
        throw new Error("All targets must be paths");
      }
      if (p.operation === "join_paths" &&
          (item.typename !== "PathItem" || item.closed || item.guides || item.clipping || item.parent.typename === "CompoundPathItem")) {
        throw new Error("All targets must be open, standalone artwork paths");
      }
      if (p.operation === "outline_stroke" &&
          (item.typename !== "PathItem" || !item.stroked || item.guides || item.clipping)) {
        throw new Error("All targets must be stroked artwork paths");
      }
      if (p.operation === "simplify_paths") {
        if (item.typename === "PathItem" && (item.guides || item.clipping)) throw new Error("Select artwork paths for Simplify");
        before += simplifyAnchorCount(item);
      }
      items.push(item);
    }
    doc.selection = items;
    if (!doc.selection || doc.selection.length !== items.length) throw new Error("Could not select all targets");
    if (p.operation === "pathfinder") {
      app.executeMenuCommand("group");
    }
    if (p.operation === "simplify_paths") {
      app.loadAction(new File(p.action_file));
      try { app.doScript("Simplify", p.action_set, false); }
      finally { app.unloadAction(p.action_set, ""); }
    } else {
      app.executeMenuCommand(p.command);
    }
    if (p.operation === "pathfinder") app.executeMenuCommand("expandStyle");

    var selection = doc.selection || [];
    if (p.operation === "make_live_repeat" && (selection.length !== 1 || selection[0].typename !== p.repeat_class)) {
      // Mirror Repeat can enter isolation mode and clear the normal document selection.
      var repeats = doc[p.repeat_collection];
      selection = [];
      for (var ri = 0; ri < repeats.length; ri++) {
        if (!previousRepeatIds["id:" + repeats[ri].uuid]) selection.push(repeats[ri]);
      }
      if (selection.length !== 1 || selection[0].typename !== p.repeat_class) {
        throw new Error("Illustrator did not return one native " + p.repeat_type + " repeat");
      }
    }
    if (!selection.length) throw new Error("The command left no selected result; inspect the artwork before retrying");
    if (p.operation === "join_paths" && (selection.length !== 1 || selection[0].typename !== "PathItem" ||
        (items.length === 1 && !selection[0].closed))) {
      throw new Error("Illustrator did not return the joined path");
    }
    if ((p.operation === "make_blend" || p.operation === "make_envelope") &&
        (selection.length !== 1 || selection[0].typename !== "PluginItem")) {
      throw new Error("Illustrator did not return a blend or envelope object");
    }
    var results = [];
    var after = 0;
    for (var j = 0; j < selection.length; j++) {
      if (p.operation === "simplify_paths") after += simplifyAnchorCount(selection[j]);
      var id = p.operation === "simplify_paths" ? ensureUUID(selection[j]) : reassignUUID(selection[j]);
      results.push({ uuid: id, type: selection[j].typename });
    }
    var result = { success: true, objects: results };
    if (p.operation === "make_live_repeat") {
      result.repeat_type = p.repeat_type;
      result.editing_mode = doc.activeLayer != previousLayer;
    }
    if (p.operation === "simplify_paths") {
      result.anchors_before = before;
      result.anchors_after = after;
    }
    writeResultFile(RESULT_PATH, result);
  } catch (e) {
    try { doc.selection = previousSelection; } catch (restoreError) {}
    writeResultFile(RESULT_PATH, { error: true, message: e.message, line: e.line });
  }
}
`;

const simplifyOptions = {
  curve_precision: z.number().min(0).max(100).default(95).describe('Simplify curve precision (0-100%)'),
  angle_threshold: z.number().min(0).max(180).default(0).describe('Corner angle threshold in degrees'),
};
const repeatType = z.enum(['grid', 'radial', 'mirror']).describe('Native live repeat type');

// The recorded native action can run without opening Illustrator's Simplify dialog.
// See https://community.adobe.com/questions-652/script-file-js-for-simplify-the-path-points-776628
function simplifyAction(set: string, precision: number, angle: number): string {
  const name = (value: string) => `[ ${value.length} ${Buffer.from(value, 'ascii').toString('hex')} ]`;
  const parameter = (index: number, key: string, type: string, value: string, unit = '') =>
    `/parameter-${index} { /key ${Buffer.from(key, 'ascii').readUInt32BE()} /showInPalette 4294967295 /type (${type}) /value ${value}${unit} }`;
  return [
    `/version 3 /name ${name(set)} /isOpen 0 /actionCount 1`,
    `/action-1 { /name ${name('Simplify')} /keyIndex 0 /colorIndex 0 /isOpen 0 /eventCount 1`,
    `/event-1 { /internalName (ai_plugin_simplify) /localizedName ${name('Simplify')} /useRulersIn1stQuadrant 0`,
    '/isOpen 0 /isOn 1 /hasDialog 1 /showDialog 0 /parameterCount 4',
    parameter(1, 'rdge', 'unit real', precision.toFixed(3), ' /unit 592474723'),
    parameter(2, 'amnt', 'unit real', angle.toFixed(3), ' /unit 591490663'),
    parameter(3, 'smth', 'boolean', '0'),
    parameter(4, 'smpl', 'boolean', '0'),
    '} }',
  ].join('\n');
}

export function register(server: McpServer): void {
  for (const [operation, tool] of Object.entries(operations)) {
    const inputSchema = {
      uuids: z.array(z.string()).min(tool.minimum),
      ...(operation === 'pathfinder'
        ? { pathfinder_operation: z.enum(['unite', 'minus_front', 'intersect', 'exclude']) }
        : {}),
      ...(operation === 'simplify_paths' ? simplifyOptions : {}),
      ...(operation === 'make_live_repeat' ? { repeat_type: repeatType } : {}),
    };
    server.registerTool(operation, {
      description: tool.description,
      inputSchema,
      annotations: DESTRUCTIVE_ANNOTATIONS,
    }, async (params) => {
      if (operation === 'simplify_paths') {
        const parsed = z.object(simplifyOptions).parse(params);
        // Illustrator caches actions by set name, so each request uses a unique set.
        const set = `McpSimplify${randomUUID().replaceAll('-', '')}`;
        const file = join(tmpdir(), `${set}.aia`);
        await writeFile(file, simplifyAction(set, parsed.curve_precision, parsed.angle_threshold), { flag: 'wx' });
        try {
          return await executeToolJsx(jsx, { ...params, operation, minimum: tool.minimum, action_file: file, action_set: set }, { activate: true, heavy: true });
        } finally {
          await rm(file, { force: true }).catch(() => {});
        }
      }
      if (operation === 'make_live_repeat') {
        const [command, repeatClass, repeatCollection] = repeatCommands[repeatType.parse(params.repeat_type)];
        return executeToolJsx(jsx, {
          ...params, operation, command, minimum: tool.minimum, repeat_class: repeatClass, repeat_collection: repeatCollection,
        }, { activate: true });
      }
      const pathfinder = params.pathfinder_operation as keyof typeof pathfinderCommands;
      const command = operation === 'pathfinder' ? pathfinderCommands[pathfinder] : tool.command;
      return executeToolJsx(jsx, { ...params, operation, command, minimum: tool.minimum }, { activate: true });
    });
  }
}
