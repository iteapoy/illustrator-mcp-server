import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { executeToolJsx } from '../tool-executor.js';
import { DESTRUCTIVE_ANNOTATIONS } from './shared.js';

const operations = {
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

const jsx = `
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
      if (p.operation === "outline_stroke" &&
          (item.typename !== "PathItem" || !item.stroked || item.guides || item.clipping)) {
        throw new Error("All targets must be stroked artwork paths");
      }
      items.push(item);
    }
    doc.selection = items;
    if (!doc.selection || doc.selection.length !== items.length) throw new Error("Could not select all targets");
    if (p.operation === "pathfinder") {
      app.executeMenuCommand("group");
    }
    app.executeMenuCommand(p.command);
    if (p.operation === "pathfinder") app.executeMenuCommand("expandStyle");

    var selection = doc.selection || [];
    if (!selection.length) throw new Error("The command left no selected result; inspect the artwork before retrying");
    if ((p.operation === "make_blend" || p.operation === "make_envelope") &&
        (selection.length !== 1 || selection[0].typename !== "PluginItem")) {
      throw new Error("Illustrator did not return a blend or envelope object");
    }
    var results = [];
    for (var j = 0; j < selection.length; j++) {
      results.push({ uuid: reassignUUID(selection[j]), type: selection[j].typename });
    }
    writeResultFile(RESULT_PATH, { success: true, objects: results });
  } catch (e) {
    try { doc.selection = previousSelection; } catch (restoreError) {}
    writeResultFile(RESULT_PATH, { error: true, message: e.message, line: e.line });
  }
}
`;

export function register(server: McpServer): void {
  for (const [operation, tool] of Object.entries(operations)) {
    const inputSchema = {
      uuids: z.array(z.string()).min(tool.minimum),
      ...(operation === 'pathfinder'
        ? { pathfinder_operation: z.enum(['unite', 'minus_front', 'intersect', 'exclude']) }
        : {}),
    };
    server.registerTool(operation, {
      description: tool.description,
      inputSchema,
      annotations: DESTRUCTIVE_ANNOTATIONS,
    }, async (params) => {
      const pathfinder = params.pathfinder_operation as keyof typeof pathfinderCommands;
      const command = operation === 'pathfinder' ? pathfinderCommands[pathfinder] : tool.command;
      return executeToolJsx(jsx, { ...params, operation, command, minimum: tool.minimum }, { activate: true });
    });
  }
}
