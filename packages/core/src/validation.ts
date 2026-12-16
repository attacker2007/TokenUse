import type {
  CustomSourceConfig,
  ModelPricingRate,
  PricingConfigFile,
  SourcesConfigFile,
  StructuredError,
} from './types.js';
import { makeError } from './utils.js';

export interface ValidationResult<T> {
  valid: boolean;
  value?: T;
  errors: StructuredError[];
}

export function validateSourcesConfig(
  raw: unknown,
): ValidationResult<SourcesConfigFile> {
  const errors: StructuredError[] = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    errors.push(
      makeError(
        'ERR_INVALID_SOURCES_CONFIG',
        'Sources configuration must be a JSON object',
      ),
    );
    return { valid: false, errors };
  }

  const obj = raw as Record<string, unknown>;
  if (obj.version !== 1) {
    errors.push(
      makeError(
        'ERR_INVALID_SOURCES_CONFIG',
        'Sources configuration version must be 1',
      ),
    );
  }
  if (!Array.isArray(obj.sources)) {
    errors.push(
      makeError(
        'ERR_INVALID_SOURCES_CONFIG',
        'Sources configuration must contain a "sources" array',
      ),
    );
    return { valid: false, errors };
  }

  const seenIds = new Set<string>();
  for (let i = 0; i < obj.sources.length; i++) {
    const src = obj.sources[i];
    if (!src || typeof src !== 'object' || Array.isArray(src)) {
      errors.push(
        makeError(
          'ERR_INVALID_SOURCES_CONFIG',
          `Source at index ${i} must be an object`,
          { index: i },
        ),
      );
      continue;
    }
    const s = src as Record<string, unknown>;
    if (typeof s.id !== 'string' || !s.id.trim()) {
      errors.push(
        makeError(
          'ERR_INVALID_SOURCES_CONFIG',
          `Source at index ${i} is missing a non-empty "id"`,
          { index: i },
        ),
      );
    } else if (seenIds.has(s.id.trim())) {
      errors.push(
        makeError(
          'ERR_INVALID_SOURCES_CONFIG',
          `Duplicate source id "${s.id}"`,
          { id: s.id },
        ),
      );
    } else {
      seenIds.add(s.id.trim());
    }

    if (typeof s.name !== 'string' || !s.name.trim()) {
      errors.push(
        makeError(
          'ERR_INVALID_SOURCES_CONFIG',
          `Source "${String(s.id ?? i)}" is missing a non-empty "name"`,
          { index: i },
        ),
      );
    }

    if (!s.input || typeof s.input !== 'object' || Array.isArray(s.input)) {
      errors.push(
        makeError(
          'ERR_INVALID_SOURCES_CONFIG',
          `Source "${String(s.id ?? i)}" is missing an "input" object`,
          { index: i },
        ),
      );
    } else {
      const inp = s.input as Record<string, unknown>;
      if (inp.kind === 'file' || inp.kind === 'directory') {
        if (typeof inp.path !== 'string' || !inp.path.trim()) {
          errors.push(
            makeError(
              'ERR_INVALID_SOURCES_CONFIG',
              `Source "${String(s.id ?? i)}" input.path must be a non-empty string`,
              { index: i },
            ),
          );
        }
      } else if (inp.kind === 'api') {
        if (typeof inp.url !== 'string' || !inp.url.trim()) {
          errors.push(
            makeError(
              'ERR_INVALID_SOURCES_CONFIG',
              `Source "${String(s.id ?? i)}" api input.url must be a non-empty string`,
              { index: i },
            ),
          );
        }
      } else {
        errors.push(
          makeError(
            'ERR_INVALID_SOURCES_CONFIG',
            `Source "${String(s.id ?? i)}" has invalid input.kind "${String(inp.kind)}"`,
            { index: i },
          ),
        );
      }
    }

    if (!s.mapping || typeof s.mapping !== 'object' || Array.isArray(s.mapping)) {
      errors.push(
        makeError(
          'ERR_INVALID_SOURCES_CONFIG',
          `Source "${String(s.id ?? i)}" is missing a "mapping" object`,
          { index: i },
        ),
      );
    } else {
      const m = s.mapping as Record<string, unknown>;
      const validTs =
        (typeof m.timestamp === 'string' && m.timestamp.trim().length > 0) ||
        (Array.isArray(m.timestamp) &&
          m.timestamp.length > 0 &&
          m.timestamp.every((x) => typeof x === 'string' && x.trim().length > 0));
      if (!validTs) {
        errors.push(
          makeError(
            'ERR_INVALID_SOURCES_CONFIG',
            `Source "${String(s.id ?? i)}" mapping.timestamp is required`,
            { index: i },
          ),
        );
      }
    }
  }

  if (errors.length > 0) {
    return { valid: false, errors };
  }

  return {
    valid: true,
    value: {
      version: 1,
      sources: obj.sources as CustomSourceConfig[],
    },
    errors: [],
  };
}

export function validatePricingConfig(
  raw: unknown,
): ValidationResult<PricingConfigFile> {
  const errors: StructuredError[] = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    errors.push(
      makeError(
        'ERR_INVALID_PRICING_CONFIG',
        'Pricing configuration must be a JSON object',
      ),
    );
    return { valid: false, errors };
  }

  const obj = raw as Record<string, unknown>;
  if (obj.version !== 1) {
    errors.push(
      makeError(
        'ERR_INVALID_PRICING_CONFIG',
        'Pricing configuration version must be 1',
      ),
    );
  }
  if (!Array.isArray(obj.models)) {
    errors.push(
      makeError(
        'ERR_INVALID_PRICING_CONFIG',
        'Pricing configuration must contain a "models" array',
      ),
    );
    return { valid: false, errors };
  }

  for (let i = 0; i < obj.models.length; i++) {
    const item = obj.models[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      errors.push(
        makeError(
          'ERR_INVALID_PRICING_CONFIG',
          `Model pricing entry at index ${i} must be an object`,
          { index: i },
        ),
      );
      continue;
    }
    const m = item as Record<string, unknown>;
    if (typeof m.id !== 'string' || !m.id.trim()) {
      errors.push(
        makeError(
          'ERR_INVALID_PRICING_CONFIG',
          `Model pricing entry at index ${i} is missing a non-empty "id"`,
          { index: i },
        ),
      );
    }
    for (const field of ['inputPer1M', 'outputPer1M'] as const) {
      const val = m[field];
      if (typeof val !== 'number' || !Number.isFinite(val) || val < 0) {
        errors.push(
          makeError(
            'ERR_INVALID_PRICING_CONFIG',
            `Model "${String(m.id ?? i)}" field "${field}" must be a non-negative finite number`,
            { index: i, field },
          ),
        );
      }
    }
    for (const optField of [
      'cacheReadPer1M',
      'cacheWritePer1M',
      'reasoningPer1M',
    ] as const) {
      const val = m[optField];
      if (
        val !== undefined &&
        (typeof val !== 'number' || !Number.isFinite(val) || val < 0)
      ) {
        errors.push(
          makeError(
            'ERR_INVALID_PRICING_CONFIG',
            `Model "${String(m.id ?? i)}" field "${optField}" must be a non-negative finite number`,
            { index: i, field: optField },
          ),
        );
      }
    }
    if (
      m.match !== undefined &&
      (!Array.isArray(m.match) || !m.match.every((x) => typeof x === 'string'))
    ) {
      errors.push(
        makeError(
          'ERR_INVALID_PRICING_CONFIG',
          `Model "${String(m.id ?? i)}" field "match" must be an array of strings`,
          { index: i },
        ),
      );
    }
  }

  if (errors.length > 0) {
    return { valid: false, errors };
  }

  return {
    valid: true,
    value: {
      version: 1,
      replaceDefaults: Boolean(obj.replaceDefaults),
      models: obj.models as ModelPricingRate[],
    },
    errors: [],
  };
}
