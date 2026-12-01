import { z } from 'zod';
import { parseLlmJson } from '../shared/academic-utils.js';
import { AppError, type ErrorCode } from '../shared/errors.js';
import { parseTargetLanguage } from '../shared/languages.js';
import type { ArxivFormat, LocalTranslationDiagnostic, QuestionModel } from '../shared/types.js';
import { sample } from './library-base.js';

export type Input = Record<string, unknown>;
type JsonRecord = Record<string, unknown>;

export class ServiceError extends AppError {
  declare readonly diagnostic?: LocalTranslationDiagnostic;
  constructor(
    status: number,
    message: string,
    code?: ErrorCode,
    diagnostic?: LocalTranslationDiagnostic
  ) {
    super(status, message, {
      ...(code ? { code } : {}),
      ...(diagnostic ? { diagnostic } : {})
    });
    this.name = 'ServiceError';
  }
}

export class ToolArgsError extends Error {
  readonly code = 'INVALID_ARGS';
  readonly status = 400;
  readonly violations: string[];
  constructor(violations: string | readonly string[]) {
    const list = typeof violations === 'string' ? [violations] : [...violations];
    super(`invalid arguments: ${list.join('; ')}`);
    this.name = 'ToolArgsError';
    this.violations = list;
  }
}

export interface HostToolDefinition {
  name: string;
  description: string;
  parameters: JsonRecord;
  output: {
    schema: JsonRecord;
    render: (args: unknown, value: unknown) => { type: 'text'; text: string }[];
  };
  isConcurrencySafe: () => boolean;
  presentCall: (args: unknown) => { card: 'generic'; kind: 'read'; title: string };
  execute: (args: unknown, exec?: { signal?: AbortSignal }) => Promise<JsonRecord>;
}

const CONTROL_SINGLE_RE = /[\u0000-\u001f\u007f]/;
const CONTROL_MULTI_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const DOC_ID_RE = /^(pdf|web|book|abs)-[a-f0-9]{64}$/;
const PRINTABLE_SECRET_RE = /^[\x21-\x7e]+$/;
const GENERIC_ZOD_RE = /^(?:Invalid input|Too small|Too big|Invalid option)/i;

export const isObject = (value: unknown): value is Input =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export const onLoopback = (url: URL): boolean =>
  url.hostname === '[::1]' ||
  url.hostname === 'localhost' ||
  /^127\.\d+\.\d+\.\d+$/.test(url.hostname);

// SECURITY: Recursively copy only own enumerable properties onto null-prototype objects so inherited prototype keys and own '__proto__' keys cannot bypass validation.
function ownObject(raw: unknown): unknown {
  if (Array.isArray(raw)) {
    return raw.map(ownObject);
  }
  if (!isObject(raw)) {
    return raw;
  }
  const out = Object.create(null) as Record<string, unknown>;
  for (const [key, val] of Object.entries(raw)) {
    out[key] = ownObject(val);
  }
  return out;
}

function formatZodIssues(error: z.ZodError): string[] {
  return error.issues.map(issue => {
    if (issue.code === 'unrecognized_keys' && issue.keys.length) {
      return issue.keys
        .map(k => `"${k}" is not a declared property (additionalProperties: false)`)
        .join('; ');
    }
    const field = issue.path.join('.');
    return field && GENERIC_ZOD_RE.test(issue.message)
      ? `"${field}": ${issue.message}`
      : issue.message;
  });
}

function zBoundedString(name: string, max: number, required: boolean) {
  const err = `Check the ${name} length and format.`;
  return z
    .string({ error: err })
    .refine(v => !v.includes('\0') && v.length <= max && (!required || v.trim().length > 0), err);
}

export function zSingleLine(name: string, max: number, required = true): z.ZodType<string, string> {
  return zBoundedString(name, max, required)
    .transform(v => v.trim())
    .refine(v => !CONTROL_SINGLE_RE.test(v), `${name} contains invalid characters.`);
}

export const zOptionalSingleLine = (name: string, max: number): z.ZodType<string> =>
  zSingleLine(name, max, false)
    .nullish()
    .transform(v => v ?? '');

export function zMultilineText(
  name: string,
  max: number,
  opts?: { required?: boolean; controlError?: string }
): z.ZodType<string, string> {
  return zBoundedString(name, max, opts?.required ?? false)
    .refine(
      v => !CONTROL_MULTI_RE.test(v),
      opts?.controlError ?? `${name} contains invalid control characters.`
    )
    .transform(v => v.replace(/\r\n?/g, '\n'));
}

export const zIntRange = (min: number, max: number, error: string) =>
  z.int({ error }).min(min, error).max(max, error);
export const zFiniteNumber = (error: string) => z.number({ error }).finite(error);
export const zBoolFlag = (error: string) => z.boolean({ error }).default(false);

export const zMutableDocId = z
  .string({ error: 'Invalid document ID.' })
  .regex(DOC_ID_RE, 'Invalid document ID.');
export const zDocId = z.union([z.literal(sample.id), zMutableDocId], {
  error: 'Invalid document ID.'
});

export const zHttpUrl = zSingleLine('URL', 8192).transform((raw, ctx) => {
  try {
    const url = new URL(raw);
    if ((url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password) {
      return url.href;
    }
  } catch {}
  ctx.addIssue({
    code: 'custom',
    message: 'Enter a valid HTTP(S) URL without embedded credentials.'
  });
  return z.NEVER;
});

export const zModelBaseUrl = zHttpUrl.transform((href, ctx) => {
  const url = new URL(href);
  if ((url.protocol === 'http:' && !onLoopback(url)) || url.search || url.hash) {
    ctx.addIssue({
      code: 'custom',
      message:
        'Use HTTPS or loopback HTTP for the model endpoint and remove its query and fragment.'
    });
    return z.NEVER;
  }
  return url.href.replace(/\/+$/, '').replace(/\/chat\/completions$/, '');
});

const PAGE_ERR = 'The page number must be a positive integer.';
export const zPageNumber = z.int({ error: PAGE_ERR }).min(1, PAGE_ERR);
export const zArxivFormat: z.ZodType<ArxivFormat> = z.enum(['html', 'pdf'], {
  error: 'Choose html or pdf for arXiv import format.'
});
export const zTargetLanguage = z.unknown().transform((value, ctx) => {
  const parsed = parseTargetLanguage(value);
  if (!parsed.ok) {
    ctx.addIssue({ code: 'custom', message: parsed.error });
    return z.NEVER;
  }
  return parsed.value;
});

const SECRET_ERR = 'API keys must be a single line of printable characters.';
export const zSecretKey = z
  .string({ error: SECRET_ERR })
  .max(4096, SECRET_ERR)
  .regex(PRINTABLE_SECRET_RE, SECRET_ERR);

export const zQuestionModel: z.ZodType<QuestionModel> = z
  .object(
    {
      provider: zSingleLine('DSH provider', 1024),
      model: zSingleLine('DSH model', 1024),
      reasoningEffort: zSingleLine('reasoning effort', 1024).optional()
    },
    { error: 'Request parameters must be an object.' }
  )
  .transform(({ provider, model, reasoningEffort }) => ({
    provider,
    model,
    ...(reasoningEffort !== undefined && { reasoningEffort })
  }));

export function parseRpcInput<T>(schema: z.ZodType<T>, raw: unknown): T {
  const parsed = schema.safeParse(ownObject(raw));
  if (!parsed.success) {
    throw new ServiceError(
      400,
      formatZodIssues(parsed.error)[0] ?? 'Invalid request parameters.',
      'INVALID_INPUT'
    );
  }
  return parsed.data;
}

export function validated<T, R>(schema: z.ZodType<T>, handler: (input: T) => R): (raw: Input) => R;
export function validated<T, R, O>(
  schema: z.ZodType<T>,
  handler: (input: T, options?: O) => R
): (raw: Input, options?: O) => R;
export function validated<T, R, O>(
  schema: z.ZodType<T>,
  handler: (input: T, options?: O) => R
): (raw: Input, options?: O) => R {
  return (raw, options) => handler(parseRpcInput(schema, raw), options);
}

export function parseLlmJsonAs<T>(
  raw: string,
  schema: z.ZodType<T>,
  opts?: { extractObject?: boolean }
): T | undefined {
  const parsed = parseLlmJson(raw, opts);
  if (parsed === undefined) {
    return undefined;
  }
  const result = schema.safeParse(parsed);
  return result.success ? result.data : undefined;
}

const TOOL_OUTPUT_SPEC: HostToolDefinition['output'] = {
  schema: { type: 'object', description: 'Read-only Paper Reader JSON response.' },
  render: (_args: unknown, value: unknown) => [
    { type: 'text', text: JSON.stringify(value, null, 2) }
  ]
};

export function defineReadTool<T>(spec: {
  name: string;
  description: string;
  title: string;
  schema: z.ZodType<T>;
  allowEmpty?: boolean;
  execute: (args: T, exec?: { signal?: AbortSignal }) => Promise<unknown>;
}): HostToolDefinition {
  const { $schema: _schema, ...parameters } = z.toJSONSchema(spec.schema, {
    target: 'draft-2020-12',
    io: 'input'
  }) as JsonRecord;
  return {
    name: spec.name,
    description: spec.description,
    parameters,
    output: TOOL_OUTPUT_SPEC,
    isConcurrencySafe: () => true,
    presentCall: () => ({ card: 'generic', kind: 'read', title: spec.title }),
    execute: async (rawArgs, exec) => {
      const candidate = spec.allowEmpty && rawArgs === undefined ? {} : rawArgs;
      const parsed = spec.schema.safeParse(ownObject(candidate));
      if (!parsed.success) {
        throw new ToolArgsError(formatZodIssues(parsed.error));
      }
      return JSON.parse(JSON.stringify(await spec.execute(parsed.data, exec))) as JsonRecord;
    }
  };
}
