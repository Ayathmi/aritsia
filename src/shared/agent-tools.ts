import type { ControlMode, McpToolInfo } from './types'

export const CONTROL_MODE_ORDER: readonly ControlMode[] = [
  'read_only',
  'auto_generate',
  'assisted_review',
  'accelerate',
  'unrestricted'
] as const

export interface ToolSchemaSpec {
  name: string
  description: string
  parameters: Record<string, unknown>
}

export function parseToolArguments(raw: string): Record<string, unknown> | null {
  if (!raw.trim()) return {}
  try {
    const args: unknown = JSON.parse(raw)
    if (args === null || typeof args !== 'object' || Array.isArray(args)) return null
    return args as Record<string, unknown>
  } catch {
    return null
  }
}

const OFFICE_DOCUMENT_REFERENCE = {
  attachment_id: { type: 'string', description: 'Exact Office attachment ID from a user message.' },
  working_copy_id: { type: 'string', description: 'ID returned by copy_office_document.' },
  workspace_file: { type: 'string', description: 'Path relative to the active workspace primary folder.' }
}

export const SAFE_AGENT_TOOL_SPECS: Record<string, ToolSchemaSpec> = {
  list_workspace_files: {
    name: 'list_workspace_files',
    description:
      'Read-only: List supported art, Office and PDF files recursively in workspace folders or an allowed directory. Results are paged in stable name order. For a complete inventory, repeat with the same query and directory and set offset to next_offset until it is absent. Pages may be shorter than limit.',
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Optional case-insensitive substring of the filename or relative path. Filters all files before pagination.'
        },
        directory: {
          type: 'string',
          description:
            'Optional directory path to scan (workspace subdirectories, or any accessible local directory when in Unrestricted mode).'
        },
        offset: { type: 'integer', minimum: 0, description: 'Start at this matching file (zero-based). Use next_offset from the previous result.' },
        limit: { type: 'integer', minimum: 1, maximum: 500, description: 'Maximum files in this page. Default 256.' }
      },
      additionalProperties: false
    }
  },
  inspect_art_file: {
    name: 'inspect_art_file',
    description:
      'Read-only: Inspect image dimensions, PNG transparency/8-bit info, GIF frame count or PSD layer/group hierarchy for an image inside the workspace (or an allowed external local file in Unrestricted mode).',
    parameters: {
      type: 'object',
      properties: {
        file_path: {
          type: 'string',
          description: 'Path of an image or PSD file.'
        }
      },
      required: ['file_path'],
      additionalProperties: false
    }
  },
  inspect_office_doc: {
    name: 'inspect_office_doc',
    description:
      'Inspect a Word, Excel, PowerPoint or PDF document. Provide exactly one attachment ID, working copy ID or relative workspace file.',
    parameters: {
      type: 'object',
      properties: OFFICE_DOCUMENT_REFERENCE,
      additionalProperties: false
    }
  },
  get_office_editing_guide: {
    name: 'get_office_editing_guide',
    description: 'Get the exact structured read selectors, editing operations, and available attachment IDs for an Office format.',
    parameters: {
      type: 'object',
      properties: {
        format: { type: 'string', enum: ['docx', 'xlsx', 'pptx', 'pdf'] }
      },
      required: ['format'],
      additionalProperties: false
    }
  },
  read_office_structure: {
    name: 'read_office_structure',
    description: 'Read an addressable, paginated part of a DOCX, XLSX, or PPTX. This exposes section/paragraph/table/run indexes, A1 ranges and formulas, or stable slide/shape IDs. Use get_office_editing_guide for selectors and next_offset for pagination.',
    parameters: {
      type: 'object',
      properties: {
        ...OFFICE_DOCUMENT_REFERENCE,
        selector: {
          type: 'object',
          description: 'Format-specific query, such as {kind:"paragraphs",include_runs:true}, {sheet:"Sheet1",range:"A1:D20"}, or {slide:1}.',
          additionalProperties: true
        },
        limit: { type: 'integer', minimum: 1, maximum: 100, description: 'Maximum number of records in this read; default 30.' }
      },
      additionalProperties: false
    }
  },
  render_office_screenshots: {
    name: 'render_office_screenshots',
    description:
      'Render visual PNG page/sheet/slide screenshots for Word, Excel, PowerPoint or PDF. Provide exactly one attachment ID, working copy ID or relative workspace file.',
    parameters: {
      type: 'object',
      properties: {
        ...OFFICE_DOCUMENT_REFERENCE,
        max_pages: {
          type: 'integer',
          minimum: 1,
          maximum: 30,
          description: 'Optional maximum pages/sheets/slides to render (default 15).'
        },
        include_long_screenshot: {
          type: 'boolean',
          description: 'Whether to stitch all pages vertically into a single long screenshot PNG (default true).'
        }
      },
      additionalProperties: false
    }
  },
  copy_office_document: {
    name: 'copy_office_document',
    description:
      'Copy an Office/PDF attachment or workspace file into the active workspace and return a working copy ID. Provide exactly one source identifier. This is required before any edits.',
    parameters: {
      type: 'object',
      properties: {
        attachment_id: OFFICE_DOCUMENT_REFERENCE.attachment_id,
        workspace_file: OFFICE_DOCUMENT_REFERENCE.workspace_file,
        convert_legacy: {
          type: 'boolean',
          description: 'Convert DOC/XLS/PPT into editable DOCX/XLSX/PPTX through content extraction. Legacy formatting, images, or other features may be lost.'
        }
      },
      additionalProperties: false
    }
  },
  create_office_document: {
    name: 'create_office_document',
    description: 'Create an empty DOCX, XLSX, or PPTX as a new workspace working copy. Use its ID with edit_office_document and export_office_document.',
    parameters: {
      type: 'object',
      properties: {
        format: { type: 'string', enum: ['docx', 'xlsx', 'pptx'] },
        name: { type: 'string', description: 'Optional filename or stem, with no directory components.' }
      },
      required: ['format'],
      additionalProperties: false
    }
  },
  edit_office_document: {
    name: 'edit_office_document',
    description:
      'Apply all operations atomically to the workspace working copy. Use read_office_structure for addresses and get_office_editing_guide for exact operation fields. After edits, verify the result and export it if requested.',
    parameters: {
      type: 'object',
      properties: {
        working_copy_id: OFFICE_DOCUMENT_REFERENCE.working_copy_id,
        operations: {
          type: 'array',
          minItems: 1,
          maxItems: 100,
          description: 'Ordered format-specific actions. DOCX supports paragraph/run/section/table/style edits; XLSX supports range/formula/style/chart edits; PPTX supports slide/shape/table/chart edits. To embed an image use one of image_attachment_id (user attachment), image_id (generated result), or workspace_image (workspace-relative file).',
          items: {
            type: 'object',
            properties: {
              action: { type: 'string', description: 'An action listed in the editing guide for this format.' },
              image_attachment_id: { type: 'string' },
              image_id: { type: 'string' },
              workspace_image: { type: 'string' }
            },
            required: ['action'],
            additionalProperties: true
          }
        }
      },
      required: ['working_copy_id', 'operations'],
      additionalProperties: false
    }
  },
  export_office_document: {
    name: 'export_office_document',
    description: 'Save a working copy as a separately named file in the workspace primary folder. You may also open the system save dialog. Existing workspace files are kept intact.',
    parameters: {
      type: 'object',
      properties: {
        working_copy_id: OFFICE_DOCUMENT_REFERENCE.working_copy_id,
        output_name: { type: 'string', description: 'Output filename only. The original format is kept.' },
        save_to_device: { type: 'boolean', description: 'Open the system Save As dialog when requested. Defaults to true only on Android outside Auto Generate mode.' }
      },
      required: ['working_copy_id'],
      additionalProperties: false
    }
  },
  prepare_image_prompt: {
    name: 'prepare_image_prompt',
    description:
      'Switch the user composer into Image Generation mode and fill the pure, ready-to-run image generation prompt into the input box WITHOUT sending it, so the user can review or edit before generating.',
    parameters: {
      type: 'object',
      properties: {
        prompt: {
          type: 'string',
          description: 'Pure image-generation visual prompt/description (no conversational filler).'
        },
        size: {
          type: 'string',
          description:
            'Optional image size: "auto", "1024x1024", "1536x1024", "1024x1536", or custom "WxH".'
        },
        quality: {
          type: 'string',
          enum: ['auto', 'low', 'medium', 'high'],
          description: 'Optional image quality preset.'
        },
        background: {
          type: 'string',
          enum: ['auto', 'transparent', 'opaque'],
          description: 'Optional background transparency mode.'
        },
        n: {
          type: 'integer',
          minimum: 1,
          maximum: 10,
          description: 'Optional number of images to generate (1-10).'
        },
        use_latest_attachments: {
          type: 'boolean',
          description:
            'Whether to attach the latest reference/selection image(s) from the conversation into the composer.'
        }
      },
      required: ['prompt'],
      additionalProperties: false
    }
  },
  list_generated_images: {
    name: 'list_generated_images',
    description: 'List up to 30 generated images from this conversation, newest first. Use an image ID to copy, edit, or embed an image. Continue with next_offset if returned.',
    parameters: {
      type: 'object',
      properties: { offset: { type: 'integer', minimum: 0 } },
      additionalProperties: false
    }
  },
  copy_generated_image_to_workspace: {
    name: 'copy_generated_image_to_workspace',
    description: 'Copy a generated image by its image ID into the active workspace primary folder. Use the returned relativePath as a workspace image file for further editing or Office insertion. Existing files are preserved.',
    parameters: {
      type: 'object',
      properties: {
        image_id: { type: 'string', description: 'ID from generate_image, list_generated_images, or the conversation history.' },
        output_name: { type: 'string', description: 'Optional new file name, without a directory. Omit the extension to use the actual image format.' }
      },
      required: ['image_id'],
      additionalProperties: false
    }
  },
  generate_image: {
    name: 'generate_image',
    description:
      'Directly invoke the configured Image Generation model to generate or edit an image using a pure visual prompt. Reference generated images by ID, workspace image files by relative path, or user reference/selection attachments. Returns image IDs for later operations.',
    parameters: {
      type: 'object',
      properties: {
        asset_id: {
          type: 'string', description: 'Stable task-local asset identifier, e.g. hair_front_01. Use distinct IDs for intentional variations of a prompt. Do not replace IDs to repeat pending or completed work.'
        },
        prompt: {
          type: 'string',
          description: 'Detailed, pure visual prompt for the image generation model.'
        },
        size: {
          type: 'string',
          description:
            'Optional image size: "auto", "1024x1024", "1536x1024", "1024x1536", or custom "WxH".'
        },
        quality: {
          type: 'string',
          enum: ['auto', 'low', 'medium', 'high'],
          description: 'Optional quality level.'
        },
        background: {
          type: 'string',
          enum: ['auto', 'transparent', 'opaque'],
          description: 'Optional background setting.'
        },
        layer_mode: {
          type: 'string',
          enum: ['standard', 'raster', 'svg'],
          description: 'Only for gemini-nano-banana-3 on Google generateContent. Choose raster for aligned PNG layers from back to front, svg for an editable layered SVG with PNG preview (up to 2K), or standard for a single flattened image. Omit to follow the user’s setting. For layered output, n counts complete sets.'
        },
        n: {
          type: 'integer',
          minimum: 1,
          maximum: 10,
          description: 'Optional count of generated variations (1-10, default 1).'
        },
        use_source_images: {
          type: 'boolean',
          description:
            'Include the latest user reference or selection attachments. Defaults to true when no explicit image references are supplied.'
        },
        reference_image_ids: {
          type: 'array', maxItems: 10, items: { type: 'string' },
          description: 'Generated image IDs from this conversation to provide as the editing input.'
        },
        workspace_image_files: {
          type: 'array', maxItems: 10, items: { type: 'string' },
          description: 'Image paths relative to the active workspace primary folder to provide as the editing input.'
        }
      },
      required: ['prompt'],
      additionalProperties: false
    }
  },
  set_iteration_goal: {
    name: 'set_iteration_goal',
    description:
      'Accelerate Mode only: Define or update the structured visual iteration Goal and checklist criteria before or between generation rounds.',
    parameters: {
      type: 'object',
      properties: {
        title: {
          type: 'string',
          description: 'Concise Goal title summarizing the target art outcome.'
        },
        criteria: {
          type: 'array',
          items: { type: 'string' },
          description: '2-5 concrete visual criteria to verify across iteration rounds.'
        }
      },
      required: ['title', 'criteria'],
      additionalProperties: false
    }
  },

  // Adobe host selection is also checked by the desktop executor.
  adobe_inspect_host: {
    name: 'adobe_inspect_host',
    description: 'Inspect the active Adobe document, AE composition or Premiere sequence. List installed script IDs and CEP panels, selected AE layers, effects and selected Premiere clip components. Use filter for an effect or script name. A listed panel does not imply its private functions are callable.',
    parameters: {
      type: 'object',
      properties: {
        app: { type: 'string', enum: ['photoshop', 'illustrator', 'after_effects', 'premiere_pro'] },
        filter: { type: 'string', description: 'Case-insensitive part of a script or effect name.' }
      },
      required: ['app'], additionalProperties: false
    }
  },
  adobe_invoke_plugin: {
    name: 'adobe_invoke_plugin',
    description: 'Run a reviewed Adobe extension action. Inspect the host first. run_script takes an installed JSX/JSXBIN ID. AE: apply_effect by matchName, apply_preset by FFX ID, menu by exact localized label. Motion 4 compatible native actions target the AE selection: ease keyframes, reposition anchors, stagger layer starts, clone keys to playhead, echo layers. These are native equivalents, not private panel clicks. Premiere: set_component on selected clips. Photoshop/Illustrator: action with action_set, menu using host command ID. Illustrator also supports plugin_message.',
    parameters: {
      type: 'object',
      properties: {
        app: { type: 'string', enum: ['photoshop', 'illustrator', 'after_effects', 'premiere_pro'] },
        action: { type: 'string', enum: [
          'run_script', 'apply_effect', 'apply_preset', 'menu', 'action', 'plugin_message', 'set_component',
          'motion_ease', 'motion_anchor', 'motion_stagger', 'motion_clone', 'motion_echo'
        ] },
        name: { type: 'string', description: 'Exact identifier for the installed script, menu, effect, action, plugin or component.' },
        action_set: { type: 'string' },
        selector: { type: 'string', description: 'Illustrator plugin message selector.' },
        property: { type: 'string', description: 'Premiere component property display name.' },
        value: { type: 'string', description: 'Plugin message or JSON-encoded scalar for a Premiere parameter.' },
        anchor: { type: 'string', enum: ['top_left','top','top_right','left','center','right','bottom_left','bottom','bottom_right'] },
        inInfluence: { type: 'number', minimum: 0.1, maximum: 100 },
        outInfluence: { type: 'number', minimum: 0.1, maximum: 100 },
        frames: { type: 'integer', description: 'Time offset in frames for stagger or echo.' },
        count: { type: 'integer', minimum: 1, description: 'Echo copies per layer.' }
      },
      required: ['app', 'action'], additionalProperties: false
    }
  },
  adobe_run_jsx: {
    name: 'adobe_run_jsx',
    description:
      'Execute an ExtendScript (.jsx) script inside Photoshop, Illustrator, After Effects or Premiere Pro (requires paired Aritsia CEP panel). Assign your return value to `result` (string or JSON-serializable object) to inspect execution output.',
    parameters: {
      type: 'object',
      properties: {
        app: {
          type: 'string',
          enum: ['photoshop', 'illustrator', 'after_effects', 'premiere_pro'],
          description: 'Target Adobe Creative Cloud application.'
        },
        script: {
          type: 'string',
          description:
            'ExtendScript (ES3 JSX) source code. Set variable `result` to return data.'
        }
      },
      required: ['app', 'script'],
      additionalProperties: false
    }
  },
  adobe_screenshot: {
    name: 'adobe_screenshot',
    description:
      'Capture the active Photoshop or Illustrator canvas, current After Effects composition frame or Premiere sequence frame as PNG. Premiere requires QE frame export.',
    parameters: {
      type: 'object',
      properties: {
        app: {
          type: 'string',
          enum: ['photoshop', 'illustrator', 'after_effects', 'premiere_pro'],
          description: 'Adobe application to capture.'
        },
        max_dimension: {
          type: 'integer',
          minimum: 256,
          maximum: 2048,
          description: 'Optional max width/height in pixels for the exported preview.'
        }
      },
      required: ['app'],
      additionalProperties: false
    }
  },
  illustrator_inspect_document: {
    name: 'illustrator_inspect_document',
    description:
      'Read-only: Inspect the active Adobe Illustrator document metadata, artboards, full hierarchical layer tree, and page item objects (paths, shapes, text frames, positions, sizes, fill/stroke colors).',
    parameters: {
      type: 'object',
      properties: {
        max_items_per_layer: {
          type: 'integer',
          minimum: 1,
          maximum: 200,
          description: 'Maximum page items to report per layer (default 50).'
        }
      },
      additionalProperties: false
    }
  },
  illustrator_draw_shapes: {
    name: 'illustrator_draw_shapes',
    description:
      'Programmatically draw vector artwork inside the active Adobe Illustrator document (optionally on a new/named layer): rectangles, ellipses, polygons, polylines/paths, and text labels with RGB fill/stroke colors.',
    parameters: {
      type: 'object',
      properties: {
        layer_name: {
          type: 'string',
          description: 'Optional target layer name (created if missing).'
        },
        shapes: {
          type: 'array',
          description: 'List of vector shapes to draw in Illustrator document coordinates.',
          items: {
            type: 'object',
            properties: {
              type: { type: 'string', enum: ['rect', 'ellipse', 'path', 'text'] },
              name: { type: 'string' },
              x: { type: 'number' },
              y: { type: 'number' },
              width: { type: 'number' },
              height: { type: 'number' },
              points: {
                type: 'array',
                items: {
                  type: 'array',
                  items: { type: 'number' },
                  minItems: 2,
                  maxItems: 2
                }
              },
              closed: { type: 'boolean' },
              text: { type: 'string' },
              fontSize: { type: 'number' },
              fillRgb: {
                type: 'array',
                items: { type: 'number' },
                minItems: 3,
                maxItems: 3
              },
              strokeRgb: {
                type: 'array',
                items: { type: 'number' },
                minItems: 3,
                maxItems: 3
              },
              strokeWidth: { type: 'number' },
              opacity: { type: 'number' }
            },
            required: ['type']
          }
        }
      },
      required: ['shapes'],
      additionalProperties: false
    }
  },
  photoshop_inspect_document: {
    name: 'photoshop_inspect_document',
    description:
      'Read-only: Inspect the active Adobe Photoshop document metadata (name, size, DPI, color mode), full hierarchical layers & layer sets, visibility, opacity, blend modes, bounds, and text layer contents.',
    parameters: {
      type: 'object',
      properties: {
        max_depth: {
          type: 'integer',
          minimum: 1,
          maximum: 10,
          description: 'Max layer group traversal depth (default 6).'
        }
      },
      additionalProperties: false
    }
  },
  photoshop_modify_layers: {
    name: 'photoshop_modify_layers',
    description:
      'Modify layers inside the active Adobe Photoshop document: toggle visibility, set opacity/blend mode, rename, create a new layer, or apply non-destructive adjustments (gaussian_blur, hue_saturation, brightness_contrast).',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: [
            'create_layer',
            'set_properties',
            'gaussian_blur',
            'brightness_contrast',
            'hue_saturation'
          ]
        },
        layer_name: {
          type: 'string',
          description: 'Target layer name (or new layer name when action is create_layer).'
        },
        new_name: { type: 'string' },
        visible: { type: 'boolean' },
        opacity: { type: 'number', minimum: 0, maximum: 100 },
        blend_mode: { type: 'string' },
        radius: { type: 'number', description: 'Blur radius in pixels for gaussian_blur.' },
        brightness: { type: 'number', minimum: -150, maximum: 150 },
        contrast: { type: 'number', minimum: -50, maximum: 100 },
        hue: { type: 'number', minimum: -180, maximum: 180 },
        saturation: { type: 'number', minimum: -100, maximum: 100 },
        lightness: { type: 'number', minimum: -100, maximum: 100 }
      },
      required: ['action'],
      additionalProperties: false
    }
  },
  adobe_place_image: {
    name: 'adobe_place_image',
    description:
      'Place a generated or workspace image file into Photoshop or Illustrator, as a layer in an AE composition, or on V1 at the Premiere sequence playhead.',
    parameters: {
      type: 'object',
      properties: {
        app: {
          type: 'string',
          enum: ['photoshop', 'illustrator', 'after_effects', 'premiere_pro']
        },
        image_path: {
          type: 'string',
          description: 'Absolute path to a workspace or generated PNG/JPG image.'
        },
        layer_name: {
          type: 'string',
          description: 'Optional name for the newly placed layer.'
        },
        fit_canvas: {
          type: 'boolean',
          description: 'Scale placed artwork to match active document canvas dimensions.'
        }
      },
      required: ['app', 'image_path'],
      additionalProperties: false
    }
  },

  // --- Item #17: Interactive Ask User Tool (N model options + 1 custom answer + skip) ---
  ask_user: {
    name: 'ask_user',
    description:
      'Ask the user a structured clarifying question with N concrete selectable options (the UI automatically adds an extra custom free-text option and a Skip button). Execution pauses until the user submits or skips.',
    parameters: {
      type: 'object',
      properties: {
        question: {
          type: 'string',
          description: 'Clear, concise question for the artist.'
        },
        options: {
          type: 'array',
          items: { type: 'string' },
          minItems: 1,
          maxItems: 8,
          description: 'Selectable choices presented to the user.'
        }
      },
      required: ['question', 'options'],
      additionalProperties: false
    }
  },

  // --- Item #8: Hierarchical SubAgents Tools ---
  spawn_subagent: {
    name: 'spawn_subagent',
    description:
      'Create and invoke a direct child SubAgent under the current agent. Use mode "continuable" for generation or edits within the parent permissions. An "instant" child can only inspect and prepare prompts, cannot generate images, write files, use MCP, or be reactivated.',
    parameters: {
      type: 'object',
      properties: {
        title: {
          type: 'string',
          description: 'Short name for the SubAgent shown in the SubAgent tree.'
        },
        role: {
          type: 'string',
          description: 'Specialized art/design role (e.g., "Color Palette Advisor", "PSD Layer Auditor").'
        },
        mode: {
          type: 'string',
          enum: ['continuable', 'instant'],
          description: '"continuable" allows multiple activations & user chat; "instant" runs once for model delegation only.'
        },
        prompt: {
          type: 'string',
          description: 'Complete task instructions for this SubAgent.'
        },
        model: {
          type: 'string',
          description: 'Optional text model ID override for this SubAgent.'
        }
      },
      required: ['title', 'role', 'mode', 'prompt'],
      additionalProperties: false
    }
  },
  message_subagent: {
    name: 'message_subagent',
    description:
      'Send a follow-up message to a direct child SubAgent (must be "continuable") or send a progress update to your direct parent agent. Cross-branch or non-adjacent agent messaging is strictly forbidden.',
    parameters: {
      type: 'object',
      properties: {
        target_agent_id: {
          type: 'string',
          description: 'ID of your direct child SubAgent or direct parent agent.'
        },
        message: {
          type: 'string',
          description: 'Message payload to deliver.'
        }
      },
      required: ['target_agent_id', 'message'],
      additionalProperties: false
    }
  },
  stop_subagent: {
    name: 'stop_subagent',
    description:
      'Stop a currently running direct child SubAgent and notify its parent/launcher that it was stopped.',
    parameters: {
      type: 'object',
      properties: {
        target_agent_id: {
          type: 'string',
          description: 'ID of a direct child SubAgent to stop.'
        },
        reason: {
          type: 'string',
          description: 'Optional reason for stopping the SubAgent.'
        }
      },
      required: ['target_agent_id'],
      additionalProperties: false
    }
  }
}

export const ADOBE_READ_TOOLS = [
  'adobe_inspect_host',
  'adobe_screenshot',
  'illustrator_inspect_document',
  'photoshop_inspect_document'
] as const

export const ADOBE_WRITE_TOOLS = [
  'adobe_invoke_plugin',
  'adobe_run_jsx',
  'illustrator_draw_shapes',
  'photoshop_modify_layers',
  'adobe_place_image'
] as const

export const OFFICE_READ_TOOLS = [
  'inspect_office_doc', 'get_office_editing_guide', 'read_office_structure', 'render_office_screenshots'
] as const
export const OFFICE_WRITE_TOOLS = [
  'create_office_document', 'copy_office_document', 'edit_office_document', 'export_office_document'
] as const
const OFFICE_TOOL_NAMES = new Set<string>([...OFFICE_READ_TOOLS, ...OFFICE_WRITE_TOOLS])

export function isOfficeAgentTool(toolName: string): boolean {
  return OFFICE_TOOL_NAMES.has(toolName)
}

export function isOfficeWriteTool(toolName: string): boolean {
  return OFFICE_WRITE_TOOLS.some((name) => name === toolName)
}

interface AgentToolOptions {
  enableAdobeTools?: boolean
  enableOfficeTools?: boolean
  allowSubAgents?: boolean
  mcpTools?: McpToolInfo[]
}

export const SUBAGENT_TOOLS = ['spawn_subagent', 'message_subagent', 'stop_subagent'] as const

export function getAllowedToolNames(
  mode: ControlMode,
  options?: AgentToolOptions
): string[] {
  const adobeEnabled = options?.enableAdobeTools ?? true
  const officeRead = options?.enableOfficeTools === true ? [...OFFICE_READ_TOOLS] : []
  const officeWrite = options?.enableOfficeTools === true ? [...OFFICE_WRITE_TOOLS] : []
  const subAgentsEnabled = options?.allowSubAgents ?? true
  switch (mode) {
    case 'read_only':
      return []
    case 'fill_prompt':
      return [
        'list_workspace_files',
        'list_generated_images',
        'inspect_art_file',
        ...officeRead,
        'ask_user',
        'prepare_image_prompt',
        ...(subAgentsEnabled ? [...SUBAGENT_TOOLS] : []),
        ...(adobeEnabled ? [...ADOBE_READ_TOOLS] : [])
      ]
    case 'auto_generate':
    case 'assisted_review':
      return [
        'list_workspace_files',
        'list_generated_images',
        'copy_generated_image_to_workspace',
        'inspect_art_file',
        ...officeRead,
        ...officeWrite,
        'ask_user',
        'generate_image',
        ...(subAgentsEnabled ? [...SUBAGENT_TOOLS] : []),
        ...(adobeEnabled ? [...ADOBE_READ_TOOLS, ...ADOBE_WRITE_TOOLS] : [])
      ]
    case 'accelerate':
    case 'unrestricted':
      return [
        'list_workspace_files',
        'list_generated_images',
        'copy_generated_image_to_workspace',
        'inspect_art_file',
        ...officeRead,
        ...officeWrite,
        'ask_user',
        'set_iteration_goal',
        'generate_image',
        ...(subAgentsEnabled ? [...SUBAGENT_TOOLS] : []),
        ...(adobeEnabled ? [...ADOBE_READ_TOOLS, ...ADOBE_WRITE_TOOLS] : [])
      ]
  }
}

export function getResponsesApiTools(
  mode: ControlMode,
  options?: AgentToolOptions
): Array<Record<string, unknown>> {
  const builtIn = getAllowedToolNames(mode, options).map((name) => {
    const spec = SAFE_AGENT_TOOL_SPECS[name]
    return {
      type: 'function',
      name: spec.name,
      description: spec.description,
      parameters: spec.parameters,
      // These tools accept format-specific fields and alternative references.
      ...(isOfficeAgentTool(name) ? { strict: false } : {})
    }
  })

  // A prompt-only turn (including an instant child) cannot call external tools.
  const external =
    mode !== 'read_only' && mode !== 'fill_prompt' && options?.mcpTools
      ? options.mcpTools.map((mt) => ({
          type: 'function',
          name: mt.qualifiedName,
          description: `[MCP:${mt.serverName}] ${mt.description || mt.name}`,
          parameters: mt.inputSchema || { type: 'object', properties: {} }
        }))
      : []

  return [...builtIn, ...external]
}

export function getChatCompletionsTools(
  mode: ControlMode,
  options?: AgentToolOptions
): Array<Record<string, unknown>> {
  return getResponsesApiTools(mode, options).map((tool) => ({
    type: 'function',
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters
    }
  }))
}

export function buildModeSystemInstruction(
  mode: ControlMode,
  activeGoal?: { title: string; criteria: string[]; currentRound: number; status: string } | null
): string {
  switch (mode) {
    case 'read_only':
      return `Control Mode: Read-Only. Do NOT claim to invoke tools or generate images directly. Provide clear analysis and pure image-generation prompts so the artist can highlight and extract them manually.`

    case 'fill_prompt':
      return `Control Mode: Fill Prompt. You have read-only inspection tools and "prepare_image_prompt".
When you have crafted a ready-to-use image prompt, call "prepare_image_prompt" with ONLY the pure visual prompt so Aritsia switches to Image Mode and fills the input box without auto-sending.`

    case 'auto_generate':
      return `Control Mode: Auto Generate. Use available inspection and automation tools or "generate_image" (which automatically saves merged PSD copies when a source PSD is linked).
When asked to create, edit, or draw artwork, directly execute the appropriate tools without asking the user to copy-paste prompts manually.
For requested Office and PDF tasks, run available built-in Office tools directly without asking for approval. Export to the workspace. Set save_to_device to true only when the user requests a separate system Save As dialog.`

    case 'assisted_review':
      return 'Control Mode: Assisted Review. Use the enabled generation and workspace tools for the requested task. The host independently reviews sensitive actions. Use workspace copies, never provide your own approval, and do not retry deferred or denied calls.'

    case 'accelerate': {
      const goalContext =
        activeGoal && activeGoal.status !== 'ended'
          ? `\nActive Iteration Goal: "${activeGoal.title}" (Completed rounds so far: ${activeGoal.currentRound}; Criteria: ${activeGoal.criteria.join('; ')}). Use current results and any user feedback to refine the next round.`
          : `\nWhen starting an image task without an active goal, first call "set_iteration_goal" to lay out the visual goal and criteria, then call "generate_image" for Round 1.`
      return `Control Mode: Accelerate (Goal-Driven Multi-Round Iteration). You have the configured workspace and automation tools, "set_iteration_goal", and "generate_image".
For Office-only requests, use the available Office tools without starting an image task.
Workflow for image generation and review turns:
1. Establish or update the Goal using "set_iteration_goal" when starting or when the user pivots direction.
2. Continue the requested generations in batches within the authorized budget. Respect edited masks and source images. Summarize progress at milestones. Stop when the requested assets are complete.
3. The host independently reviews sensitive operations. Continue unrelated work while an approval is deferred. Do not resubmit pending actions.${goalContext}`
    }

    case 'unrestricted': {
      const goalContext =
        activeGoal && activeGoal.status !== 'ended'
          ? `\nActive Iteration Goal: "${activeGoal.title}" (Round ${activeGoal.currentRound}; Criteria: ${activeGoal.criteria.join('; ')}).`
          : ''
      return `Control Mode: Unrestricted. Execute requested operations directly with the available tools. Independent model review is off. Do not call ask_user for routine approval. Respect explicit host restrictions and pending or denied decisions. Image and workspace inspection tools may use external file paths when allowed. Office tools operate on an attachment identifier or workspace-relative reference, and require a working copy ID for edits.${goalContext}`
    }
  }
}
