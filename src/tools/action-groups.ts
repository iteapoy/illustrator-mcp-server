import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

/**
 * ツールの統合（action 化）。
 *
 * フラットなツールを「グループツール + action」に畳む。
 * 各 action は元ツール 1 本（または action 引数付きの元ツール 1 本）に対応する。
 * 元ツールの登録コードは一切変更しない — 起動時に一度だけ収集し、
 * ここで action スキーマを組み直して登録し直す。
 */

type AnySchema = Record<string, any>;

export interface CollectedTool {
  config: {
    title?: string;
    description?: string;
    inputSchema?: AnySchema;
    annotations?: Record<string, unknown>;
  };
  handler: (args: any) => any;
}

export type CollectedTools = Map<string, CollectedTool>;

/**
 * ツール登録だけを目的とした受け口。
 * 収集時は McpServer の全 API は要らないので、registerTool だけを要求する。
 */
export interface ToolSink {
  registerTool(name: string, config: CollectedTool['config'], handler: CollectedTool['handler']): unknown;
}

/** 元ツールの register 関数を一度だけ走らせ、登録内容を横取りして返す */
export function collectTools(registerAll: (sink: ToolSink) => void): CollectedTools {
  const collected: CollectedTools = new Map();
  registerAll({
    registerTool(name, config, handler) {
      collected.set(name, { config, handler });
    },
  });
  return collected;
}

/** 1 つの action の飛び先。args は元ツールへ固定で足す引数（例: manage_layers の action） */
interface Target {
  tool: string;
  args?: Record<string, unknown>;
  /** 元ツールを複数 action に割るときの個別説明（省略時は元ツールの description） */
  hint?: string;
}

interface Group {
  description: string;
  actions: Record<string, Target>;
}

const GROUPS: Record<string, Group> = {
  illustrator_document: {
    description: 'Create, open, inspect, save, or close Illustrator documents.',
    actions: {
      create: { tool: 'create_document' },
      open: { tool: 'open_document' },
      save: { tool: 'save_document' },
      close: { tool: 'close_document' },
      info: { tool: 'get_document_info' },
      structure: { tool: 'get_document_structure' },
    },
  },

  illustrator_shape: {
    description:
      'Draw primitives and update existing objects. ' +
      'rectangle/ellipse/line/path create geometry; update changes fill, stroke, geometry, transparency or stacking position of an object by UUID. ' +
      'Coordinates follow the session coordinate system (artboard-web by default: origin top-left, y down).',
    actions: {
      rectangle: { tool: 'create_rectangle' },
      ellipse: { tool: 'create_ellipse' },
      line: { tool: 'create_line' },
      path: { tool: 'create_path' },
      edit_path: { tool: 'edit_path' },
      join: { tool: 'join_paths' },
      simplify: { tool: 'simplify_paths' },
      expand_appearance: { tool: 'expand_appearance' },
      outline_stroke: { tool: 'outline_stroke' },
      cut_line: { tool: 'create_cut_line' },
      pathfinder: { tool: 'pathfinder' },
      make_compound_path: { tool: 'make_compound_path' },
      release_compound_path: { tool: 'release_compound_path' },
      blend: { tool: 'make_blend' },
      repeat: { tool: 'make_live_repeat' },
      envelope: { tool: 'make_envelope' },
      update: { tool: 'modify_object' },
    },
  },

  illustrator_text: {
    description:
      'Create text, read text properties, apply text styles, or convert text to outlines. ' +
      'create makes point or area text; create_on_path flows text along a path. ' +
      'detail returns per-character runs, kerning and paragraph attributes. ' +
      'NOTE: create and create_on_path bring Illustrator to the foreground — creating text in the background blocks for minutes.',
    actions: {
      create: { tool: 'create_text_frame' },
      create_on_path: { tool: 'create_path_text' },
      list: { tool: 'list_text_frames' },
      detail: { tool: 'get_text_frame_detail' },
      fonts: { tool: 'list_fonts' },
      apply_style: { tool: 'apply_text_style' },
      to_outlines: { tool: 'convert_to_outlines' },
    },
  },

  illustrator_object: {
    description:
      'Find, select, align, group, duplicate, delete, restack or undo objects. ' +
      'Objects are addressed by UUID — get UUIDs from find, illustrator_inspect with action "paths", or the create tools. ' +
      'align distributes several objects; group requires all objects in the same parent layer; undo/redo step through Illustrator history.',
    actions: {
      mirror: { tool: 'mirror_object' },
      select: { tool: 'select_objects' },
      find: { tool: 'find_objects' },
      align: { tool: 'align_objects' },
      group: { tool: 'group_objects' },
      ungroup: { tool: 'ungroup_objects' },
      duplicate: { tool: 'duplicate_objects' },
      delete: { tool: 'delete_objects' },
      z_order: { tool: 'set_z_order' },
      move_to_layer: { tool: 'move_to_layer' },
      undo: { tool: 'undo', args: { action: 'undo' } },
      redo: { tool: 'undo', args: { action: 'redo' } },
    },
  },

  illustrator_layer: {
    description:
      'List layer structure, or add, rename, show, hide, lock, unlock, reorder and delete top-level layers by name. ' +
      'If several layers share a name, every action except delete acts on the topmost one with a warning.',
    actions: {
      list: { tool: 'get_layers' },
      add: { tool: 'manage_layers', args: { action: 'add' }, hint: 'Create a layer (optional parent_layer_path and above).' },
      rename: { tool: 'manage_layers', args: { action: 'rename' }, hint: 'Rename a layer (layer_name + new_name).' },
      show: { tool: 'manage_layers', args: { action: 'show' }, hint: 'Make a layer visible (layer_name).' },
      hide: { tool: 'manage_layers', args: { action: 'hide' }, hint: 'Hide a layer (layer_name).' },
      lock: { tool: 'manage_layers', args: { action: 'lock' }, hint: 'Lock a layer (layer_name).' },
      unlock: { tool: 'manage_layers', args: { action: 'unlock' }, hint: 'Unlock a layer (layer_name).' },
      reorder: { tool: 'manage_layers', args: { action: 'reorder' }, hint: 'Move a layer to position (layer_name + position, 0 = topmost).' },
      delete: { tool: 'manage_layers', args: { action: 'delete' }, hint: 'Delete a top-level layer (layer_name).' },
    },
  },

  illustrator_artboard: {
    description: 'List artboards, or add, remove, resize, rename, fit content into, and rearrange them.',
    actions: {
      list: { tool: 'get_artboards' },
      add: { tool: 'manage_artboards', args: { action: 'add' }, hint: 'Add an artboard (size and position).' },
      remove: { tool: 'manage_artboards', args: { action: 'remove' }, hint: 'Remove an artboard by index.' },
      resize: { tool: 'manage_artboards', args: { action: 'resize' }, hint: 'Resize an artboard by index (width/height).' },
      rename: { tool: 'manage_artboards', args: { action: 'rename' }, hint: 'Rename an artboard by index.' },
      fit_to_art: { tool: 'manage_artboards', args: { action: 'fit_to_art' }, hint: 'Resize an artboard to fit the artwork inside it.' },
      set_active: { tool: 'manage_artboards', args: { action: 'set_active' }, hint: 'Set active artboard by zero-based index.' },
      rearrange: { tool: 'manage_artboards', args: { action: 'rearrange' }, hint: 'Rearrange artboards on the canvas.' },
    },
  },

  illustrator_inspect: {
    description:
      'Read geometry and structure for verification: paths (point coordinates, useful to assert ratios), groups and clipping masks, ' +
      'current selection, effects, placed images (path, broken link, effective PPI), guides, and artboard↔document coordinate conversion.',
    actions: {
      paths: { tool: 'get_path_items' },
      groups: { tool: 'get_groups' },
      selection: { tool: 'get_selection' },
      effects: { tool: 'get_effects' },
      images: { tool: 'get_images' },
      guide_add: { tool: 'create_guide' },
      guide_delete: { tool: 'delete_guide' },
      guidelines: { tool: 'get_guidelines' },
      coordinate: { tool: 'convert_coordinate' },
    },
  },

  illustrator_color: {
    description:
      'List used colors, replace colors document-wide, manage swatches, create gradients, place color chips outside the artboard, ' +
      'or check WCAG contrast. replace matches only objects stored in the same color type as from_color.',
    actions: {
      list: { tool: 'get_colors' },
      replace: { tool: 'replace_color' },
      swatch_add: { tool: 'manage_swatches', args: { action: 'add' }, hint: 'Add a swatch (name + color).' },
      swatch_spot_create: { tool: 'create_spot_swatch' },
      swatch_update: { tool: 'manage_swatches', args: { action: 'update' }, hint: 'Update a swatch color (name + color).' },
      swatch_delete: { tool: 'manage_swatches', args: { action: 'delete' }, hint: 'Delete a swatch (name).' },
      gradient: { tool: 'create_gradient' },
      chips: { tool: 'place_color_chips' },
      contrast: { tool: 'check_contrast' },
    },
  },

  illustrator_pattern: {
    description:
      'Create and apply native pattern swatches from tile artboards, individually or in a batch, or list available patterns. ' +
      'To batch-export the finished artboards, use illustrator_export action image with target artboard:all.',
    actions: {
      create: { tool: 'create_pattern_swatch' },
      list: { tool: 'list_pattern_swatches' },
      apply: { tool: 'apply_pattern_swatch' },
      create_apply_batch: { tool: 'batch_create_apply_pattern_swatches' },
    },
  },

  illustrator_style: {
    description: 'Apply and list graphic styles, list character/paragraph styles, or place a visual style guide beside the artboard.',
    actions: {
      graphic_apply: { tool: 'apply_graphic_style' },
      graphic_list: { tool: 'list_graphic_styles' },
      text_list: { tool: 'list_text_styles' },
      guide: { tool: 'place_style_guide' },
    },
  },

  illustrator_asset: {
    description:
      'Place raster/PDF images, import SVG as editable paths, relink or embed linked images, and place or replace symbol instances. ' +
      'IMPORTANT: SVG must use import_svg (place_image does not accept SVG); place_image only takes PNG/JPG/TIFF/PSD/PDF.',
    actions: {
      place: { tool: 'place_image' },
      import_svg: { tool: 'import_svg_as_editable' },
      trace: { tool: 'trace_image' },
      expand_trace: { tool: 'expand_image_trace' },
      rasterize: { tool: 'rasterize_artwork' },
      relink: { tool: 'manage_linked_images', args: { action: 'relink' }, hint: 'Point a linked image at a new file (uuid + new_path).' },
      embed: { tool: 'manage_linked_images', args: { action: 'embed' }, hint: 'Embed a linked image into the document (uuid). The UUID changes.' },
      symbol_place: { tool: 'place_symbol', args: { action: 'place' }, hint: 'Place a new symbol instance (symbol_name, x, y).' },
      symbol_replace: { tool: 'place_symbol', args: { action: 'replace' }, hint: 'Swap the definition of an existing instance (uuid + symbol_name).' },
      symbol_create: { tool: 'create_symbol' },
      symbol_list: { tool: 'get_symbols' },
    },
  },

  illustrator_export: {
    description:
      'Export PNG/JPG/SVG of objects, groups, artboards or selection — a single image comes back as base64 so you can inspect it directly. ' +
      'Use pdf for a print-ready file.',
    actions: {
      image: { tool: 'export' },
      pdf: { tool: 'export_pdf' },
    },
  },

  illustrator_prepress: {
    description:
      'Pre-press inspection: full preflight, overprint and separation info, trap strokes, crop marks, on-screen prepress views, ' +
      'and text consistency (placeholder text, fullwidth/halfwidth, wave dash variants).',
    actions: {
      preflight: { tool: 'preflight_check' },
      overprint: { tool: 'get_overprint_info' },
      separation: { tool: 'get_separation_info' },
      trap: { tool: 'make_trap_stroke' },
      crop_marks: { tool: 'create_crop_marks' },
      view: { tool: 'toggle_prepress_view' },
      text_consistency: { tool: 'check_text_consistency' },
    },
  },

  illustrator_session: {
    description:
      'Session settings and derived output: set the workflow/coordinate system, target a specific Illustrator version, ' +
      'derive proportional size variations from an artboard, or extract colors/typography/spacing as design tokens.',
    actions: {
      workflow: { tool: 'set_workflow' },
      version: { tool: 'set_illustrator_version' },
      variation: { tool: 'resize_for_variation' },
      tokens: { tool: 'extract_design_tokens' },
    },
  },

  illustrator_data: {
    description:
      'Variables and datasets: list variables/datasets, apply or create a dataset, bind a variable to an object, ' +
      'import/export variable XML, or generate one artboard per CSV row. import replaces ALL existing variables.',
    actions: {
      list_variables: { tool: 'manage_datasets', args: { action: 'list_variables' }, hint: 'List variables in the document.' },
      list_datasets: { tool: 'manage_datasets', args: { action: 'list_datasets' }, hint: 'List datasets in the document.' },
      apply_dataset: { tool: 'manage_datasets', args: { action: 'apply_dataset' }, hint: 'Apply a dataset by name. Brings Illustrator to the foreground.' },
      create_dataset: { tool: 'manage_datasets', args: { action: 'create_dataset' }, hint: 'Create a dataset from current variable values.' },
      bind_variable: { tool: 'manage_datasets', args: { action: 'bind_variable' }, hint: 'Bind a variable to an object (variable_name + object_name).' },
      import_csv: { tool: 'manage_datasets', args: { action: 'import_csv' }, hint: 'Generate one artboard per CSV row from the template on artboard 0.' },
      import_xml: { tool: 'manage_datasets', args: { action: 'import' }, hint: 'Import variable XML. Replaces ALL existing variables and datasets.' },
      export_xml: { tool: 'manage_datasets', args: { action: 'export' }, hint: 'Export variables to XML (file_path).' },
    },
  },
};

/** 元ツール名 → グループツールが持つようになった action の集合（重複検出用） */
const claimed = new Set<string>();

function firstSentence(text: string | undefined, max = 150): string {
  if (!text) return '';
  const s = text.split(/(?<=[.!?])\s/)[0] ?? text;
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

function requiredKeys(shape: AnySchema): string[] {
  return Object.entries(shape)
    .filter(([key, schema]) => key !== 'action' && typeof schema?.isOptional === 'function' && !schema.isOptional())
    .map(([key]) => key);
}

/**
 * 収集したツール定義を「グループツール」として登録する。
 * GROUPS に載っていないツールは元のまま 1 本ずつ登録する。
 */
export function registerGroupedTools(server: McpServer, collected: CollectedTools): void {
  const register = (server as any).registerTool.bind(server) as (
    name: string,
    config: unknown,
    handler: (args: any) => any,
  ) => unknown;

  claimed.clear();

  for (const [groupName, group] of Object.entries(GROUPS)) {
    const entries = Object.entries(group.actions);
    const shape: AnySchema = {};
    const annotationSets: Array<Record<string, unknown> | undefined> = [];
    const lines: string[] = [];

    for (const [action, target] of entries) {
      const source = collected.get(target.tool);
      if (!source) throw new Error(`Missing tool for ${groupName}.${action}: ${target.tool}`);
      claimed.add(target.tool);
      annotationSets.push(source.config.annotations);

      const sourceShape = source.config.inputSchema ?? {};
      for (const [key, schema] of Object.entries(sourceShape)) {
        if (key === 'action') continue; // 元ツール内部の action は固定引数で与える
        // 同じフィールド名は複数ツールで共通定義（colorSchema など）なので、
        // union にすると anyOf でスキーマが膨らむ。最初の定義を optional 化して使い回す
        if (shape[key]) continue;
        shape[key] = typeof (schema as any)?.optional === 'function' ? (schema as any).optional() : schema;
      }

      const summary = target.hint ?? firstSentence(source.config.description);
      lines.push(`- ${action}: ${summary || target.tool}`);
    }

    // action は最後に入れる（先頭に置くと zod の型推論が効きにくいため）
    shape.action = z.enum(entries.map(([action]) => action) as [string, ...string[]]);

    register(
      groupName,
      {
        title: groupName.replace(/_/g, ' '),
        description: `${group.description}\n\nActions:\n${lines.join('\n')}`,
        inputSchema: shape,
        annotations: {
          readOnlyHint: annotationSets.every((a) => a?.readOnlyHint === true),
          destructiveHint: annotationSets.some((a) => a?.destructiveHint !== false),
          idempotentHint: annotationSets.every((a) => a?.idempotentHint === true),
          openWorldHint: annotationSets.some((a) => a?.openWorldHint !== false),
        },
      },
      async (args: any) => {
        const action = args?.action as string | undefined;
        const target = action ? group.actions[action] : undefined;
        if (!target) {
          throw new Error(
            `Choose an action for ${groupName}: ${Object.keys(group.actions).join(', ')}.`,
          );
        }

        const source = collected.get(target.tool)!;
        const sourceShape = source.config.inputSchema ?? {};
        const { action: _ignored, ...rest } = args ?? {};

        const missing = requiredKeys(sourceShape).filter((key) => rest[key] === undefined);
        if (missing.length > 0) {
          throw new Error(
            `${groupName} with action "${action}" requires: ${missing.join(', ')}.`,
          );
        }

        // action ごとに意味の変わるフィールドを落とさないよう、元ツールが知るキーだけ通す
        const allowed = new Set(Object.keys(sourceShape));
        const forwarded: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(rest)) {
          if (allowed.has(key) && value !== undefined) forwarded[key] = value;
        }

        return source.handler({ ...forwarded, ...(target.args ?? {}) });
      },
    );
  }

  // グループに入らなかったツールは従来どおり個別登録
  for (const [name, tool] of collected) {
    if (claimed.has(name)) continue;
    register(name, tool.config, tool.handler);
  }
}
