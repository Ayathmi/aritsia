import type { ControlMode } from './types'

export const CONTROL_MODE_ORDER: readonly ControlMode[] = [
  'read_only',
  'fill_prompt',
  'auto_generate',
  'accelerate'
] as const

export interface ToolSchemaSpec {
  name: string
  description: string
  parameters: Record<string, unknown>
}

export const SAFE_AGENT_TOOL_SPECS: Record<string, ToolSchemaSpec> = {
  list_workspace_files: {
    name: 'list_workspace_files',
    description:
      'Read-only: List supported art files (PSD, PNG, JPG, JPEG, WEBP, GIF, BMP) inside the current workspace folders.',
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Optional case-insensitive filename substring filter.'
        }
      },
      additionalProperties: false
    }
  },
  inspect_art_file: {
    name: 'inspect_art_file',
    description:
      'Read-only: Inspect image dimensions, PNG transparency/8-bit info, GIF frame count, or PSD layer/group hierarchy for a file inside the current workspace.',
    parameters: {
      type: 'object',
      properties: {
        file_path: {
          type: 'string',
          description: 'Path of an art file located within the current workspace.'
        }
      },
      required: ['file_path'],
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
          description:
            'Pure image-generation visual prompt/description (no conversational filler).'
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
  generate_image: {
    name: 'generate_image',
    description:
      'Directly invoke the configured Image Generation model to generate or edit an image using a pure visual prompt and optional reference/selection attachments from this conversation. Returns the generated image metadata.',
    parameters: {
      type: 'object',
      properties: {
        prompt: {
          type: 'string',
          description:
            'Detailed, pure visual prompt for the image generation model.'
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
          description: 'Optional background setting ("transparent" for isolated game sprites/assets).'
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
            'If true (default when user attached images), passes the conversation reference/selection images to the image model for image-to-image / edit generation.'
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
  }
}

/**
 * Strictly returns ONLY the permitted safe tools for the active control mode.
 * Zero shell/command execution or destructive file tools exist at any tier.
 */
export function getAllowedToolNames(mode: ControlMode): string[] {
  switch (mode) {
    case 'read_only':
      return []
    case 'fill_prompt':
      return ['list_workspace_files', 'inspect_art_file', 'prepare_image_prompt']
    case 'auto_generate':
      return ['list_workspace_files', 'inspect_art_file', 'generate_image']
    case 'accelerate':
      return ['list_workspace_files', 'inspect_art_file', 'set_iteration_goal', 'generate_image']
  }
}

export function getResponsesApiTools(mode: ControlMode): Array<Record<string, unknown>> {
  return getAllowedToolNames(mode).map((name) => {
    const spec = SAFE_AGENT_TOOL_SPECS[name]
    return {
      type: 'function',
      name: spec.name,
      description: spec.description,
      parameters: spec.parameters
    }
  })
}

export function getChatCompletionsTools(mode: ControlMode): Array<Record<string, unknown>> {
  return getAllowedToolNames(mode).map((name) => {
    const spec = SAFE_AGENT_TOOL_SPECS[name]
    return {
      type: 'function',
      function: {
        name: spec.name,
        description: spec.description,
        parameters: spec.parameters
      }
    }
  })
}

export function buildModeSystemInstruction(
  mode: ControlMode,
  activeGoal?: { title: string; criteria: string[]; currentRound: number; status: string } | null
): string {
  switch (mode) {
    case 'read_only':
      return `Control Mode: Read-Only. Do NOT claim to invoke tools or generate images directly. Provide clear analysis and pure image-generation prompts so the artist can highlight and extract them manually.`

    case 'fill_prompt':
      return `Control Mode: Fill Prompt. You have read-only workspace inspection tools and the "prepare_image_prompt" tool.
When you have crafted a ready-to-use image prompt for the artist, call "prepare_image_prompt" with ONLY the pure visual prompt (no markdown headers or chat chatter inside the prompt field) so Aritsia switches to Image Mode and fills the composer input box for the user to review/edit and send manually.`

    case 'auto_generate':
      return `Control Mode: Auto Generate. You have read-only workspace inspection tools and the "generate_image" tool.
When the artist asks you to create, modify, render, or iterate on artwork, directly call "generate_image" with a carefully crafted pure visual prompt (and use_source_images=true if editing attached artwork/selections). Do not ask the user to copy-paste prompts manually. After the tool returns, briefly summarize the result.`

    case 'accelerate': {
      const goalContext =
        activeGoal && activeGoal.status !== 'ended'
          ? `\nActive Iteration Goal: "${activeGoal.title}" (Completed rounds so far: ${activeGoal.currentRound}; Criteria: ${activeGoal.criteria.join('; ')}). Incorporate the user's latest review feedback to refine the prompt and run the next generation round.`
          : `\nNo active iteration goal yet. First call "set_iteration_goal" to lay out the visual Goal and concrete criteria, then call "generate_image" for Round 1.`
      return `Control Mode: Accelerate (Goal-Driven Multi-Round Iteration). You have safe read-only workspace inspection tools, "set_iteration_goal", and "generate_image".
Workflow for each turn:
1. Establish or update the Goal using "set_iteration_goal" when starting or when the user pivots direction.
2. Call "generate_image" ONCE for this iteration round using the refined visual prompt.
3. Immediately after "generate_image" finishes, present a concise review note explaining what was generated in this round and invite the user's feedback (or to click "End Iteration" if satisfied). Never run multiple back-to-back generation rounds without pausing for user review.${goalContext}`
    }
  }
}
