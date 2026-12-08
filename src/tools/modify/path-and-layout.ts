import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { coordinateSystemSchema } from '../session.js';
import { executeToolJsx } from '../tool-executor.js';
import { anchorSchema } from './create-path.js';
import { DESTRUCTIVE_ANNOTATIONS } from './shared.js';

const pathFields = {
  uuid: z.string(),
  coordinate_system: coordinateSystemSchema,
};

const operations = {
  edit_path: {
    description: 'Replace path anchors and handles, set path closure, or set stroke dashes. Empty dashes restore a solid stroke.',
    schema: {
      ...pathFields,
      anchors: z.array(anchorSchema).min(2).optional(),
      closed: z.boolean().optional(),
      dash_pattern: z.array(z.number().nonnegative()).optional(),
      dash_offset: z.number().optional(),
    },
  },
  mirror_object: {
    description: 'Reflect an object about its center along the requested direction.',
    schema: { ...pathFields, axis: z.enum(['horizontal', 'vertical']) },
  },
  create_guide: {
    description: 'Create a horizontal or vertical guide spanning the active artboard.',
    schema: {
      direction: z.enum(['horizontal', 'vertical']),
      guide_position: z.number(),
      coordinate_system: coordinateSystemSchema,
    },
  },
  delete_guide: {
    description: 'Delete an unlocked guide by its UUID from the guideline list.',
    schema: { uuid: z.string() },
  },
  create_symbol: {
    description: 'Create a symbol definition from an existing object and leave the source artwork in place.',
    schema: { uuid: z.string(), symbol_name: z.string().min(1) },
  },
} as const;

const jsx = `
var problem = preflightChecks();
if (problem) {
  writeResultFile(RESULT_PATH, problem);
} else {
  try {
    var p = readParamsFile(PARAMS_PATH);
    var doc = app.activeDocument;
    var coords = p.coordinate_system || "artboard-web";
    var rect = getActiveArtboardRect();
    var item = p.uuid ? findItemByUUID(p.uuid) : null;
    if (p.uuid && (!item || isItemEffectivelyLocked(item) || !isItemEffectivelyVisible(item))) {
      throw new Error("Target is missing, locked, or hidden: " + p.uuid);
    }
    function convert(point) {
      return webToAiPoint(point.x, point.y, coords, rect);
    }
    var result = { success: true };
    if (p.operation === "edit_path") {
      if (item.typename !== "PathItem" || item.guides || item.clipping) {
        throw new Error("Target must be a regular path");
      }
      if (p.dash_pattern && p.dash_pattern.length) {
        var total = 0;
        for (var d = 0; d < p.dash_pattern.length; d++) total += p.dash_pattern[d];
        if (total <= 0) throw new Error("Dash pattern must contain a positive length");
      }
      if (p.anchors) {
        var points = [];
        for (var i = 0; i < p.anchors.length; i++) points.push(convert(p.anchors[i]));
        item.setEntirePath(points);
        for (var j = 0; j < points.length; j++) {
          var spec = p.anchors[j];
          var point = item.pathPoints[j];
          point.pointType = spec.point_type === "smooth" ? PointType.SMOOTH : PointType.CORNER;
          point.leftDirection = spec.left_handle ? convert(spec.left_handle) : points[j];
          point.rightDirection = spec.right_handle ? convert(spec.right_handle) : points[j];
        }
      }
      if (typeof p.closed === "boolean") item.closed = p.closed;
      if (p.dash_pattern) item.strokeDashes = p.dash_pattern;
      if (typeof p.dash_offset === "number") item.strokeDashOffset = p.dash_offset;
      result.uuid = p.uuid;
      result.closed = item.closed;
      result.anchorCount = item.pathPoints.length;
    } else if (p.operation === "mirror_object") {
      var xScale = p.axis === "horizontal" ? -100 : 100;
      var yScale = p.axis === "vertical" ? -100 : 100;
      item.resize(xScale, yScale, true, true, true, true, 100, Transformation.CENTER);
      result.uuid = p.uuid;
    } else if (p.operation === "create_guide") {
      var guide = resolveTargetLayer(doc).pathItems.add();
      var axisPoint = convert({ x: p.guide_position, y: p.guide_position });
      if (p.direction === "horizontal") {
        guide.setEntirePath([[rect[0], axisPoint[1]], [rect[2], axisPoint[1]]]);
      } else {
        guide.setEntirePath([[axisPoint[0], rect[1]], [axisPoint[0], rect[3]]]);
      }
      result.uuid = ensureUUID(guide);
      guide.guides = true;
    } else if (p.operation === "delete_guide") {
      if (item.typename !== "PathItem" || !item.guides) throw new Error("Target must be a guide");
      item.remove();
      result.uuid = p.uuid;
    } else if (p.operation === "create_symbol") {
      for (var si = 0; si < doc.symbols.length; si++) {
        if (doc.symbols[si].name === p.symbol_name) throw new Error("Symbol name already exists");
      }
      var symbol = doc.symbols.add(item);
      symbol.name = p.symbol_name;
      result.symbolName = symbol.name;
    }
    writeResultFile(RESULT_PATH, result);
  } catch (e) {
    writeResultFile(RESULT_PATH, { error: true, message: e.message, line: e.line });
  }
}
`;

export function register(server: McpServer): void {
  for (const [operation, tool] of Object.entries(operations)) {
    server.registerTool(operation, {
      description: tool.description,
      inputSchema: tool.schema as z.ZodRawShape,
      annotations: DESTRUCTIVE_ANNOTATIONS,
    }, async (params) => executeToolJsx(jsx, { ...params, operation }, {
      resolveCoordinate: 'coordinate_system' in tool.schema,
    }));
  }
}
