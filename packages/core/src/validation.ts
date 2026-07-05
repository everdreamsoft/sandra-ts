/**
 * Reference validation (PHP: Validation/Validator) — but enforced on
 * create AND update (PHP only ran it on create).
 *
 * Rule string format: pipe-separated, e.g. "required|string|max:64".
 * Supported: required, string, numeric, integer, boolean, email, url,
 * min:<n>, max:<n> (string length or numeric magnitude), in:<a,b,c>,
 * regex:<pattern>. A rule can also be a custom function.
 */
import { SandraValidationError } from './errors.js';
import type { RefValue } from './stores/reference.js';

export type RuleFn = (value: RefValue | undefined, field: string) => string | null;
export type ValidationRules = Record<string, string | RuleFn | Array<string | RuleFn>>;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function checkRule(rule: string, value: RefValue | undefined, field: string): string | null {
  const [name = '', arg = ''] = rule.split(/:(.*)/s);
  const present = value !== undefined && value !== null && value !== '';
  switch (name) {
    case 'required':
      return present ? null : `${field} is required`;
    case 'string':
      return !present || typeof value === 'string' ? null : `${field} must be a string`;
    case 'numeric':
      return !present || (typeof value !== 'boolean' && !Number.isNaN(Number(value))) ? null : `${field} must be numeric`;
    case 'integer':
      return !present || Number.isInteger(Number(value)) ? null : `${field} must be an integer`;
    case 'boolean':
      return !present || typeof value === 'boolean' || value === '0' || value === '1' || value === 0 || value === 1
        ? null
        : `${field} must be a boolean`;
    case 'email':
      return !present || (typeof value === 'string' && EMAIL_RE.test(value)) ? null : `${field} must be a valid email`;
    case 'url': {
      if (!present) return null;
      try {
        new URL(String(value));
        return null;
      } catch {
        return `${field} must be a valid URL`;
      }
    }
    case 'min': {
      if (!present) return null;
      const n = Number(arg);
      if (typeof value === 'number') return value >= n ? null : `${field} must be at least ${n}`;
      return String(value).length >= n ? null : `${field} must be at least ${n} characters`;
    }
    case 'max': {
      if (!present) return null;
      const n = Number(arg);
      if (typeof value === 'number') return value <= n ? null : `${field} must be at most ${n}`;
      return String(value).length <= n ? null : `${field} must be at most ${n} characters`;
    }
    case 'in': {
      if (!present) return null;
      const allowed = arg.split(',');
      return allowed.includes(String(value)) ? null : `${field} must be one of: ${arg}`;
    }
    case 'regex': {
      if (!present) return null;
      return new RegExp(arg).test(String(value)) ? null : `${field} has an invalid format`;
    }
    default:
      return null; // unknown rule names are ignored (forward compat)
  }
}

export class Validator {
  constructor(private readonly rules: ValidationRules) {}

  /**
   * Validate a ref map. In partial mode (updates) `required` only fires
   * when the field is present in the data.
   */
  validate(data: Record<string, RefValue | undefined>, opts?: { partial?: boolean }): void {
    const errors: Record<string, string[]> = {};
    for (const [field, ruleSpec] of Object.entries(this.rules)) {
      const value = data[field];
      if (opts?.partial && !(field in data)) continue;
      const rules = Array.isArray(ruleSpec) ? ruleSpec : [ruleSpec];
      for (const rule of rules) {
        const parts = typeof rule === 'string' ? rule.split('|') : [rule];
        for (const part of parts) {
          const message = typeof part === 'string' ? checkRule(part, value, field) : part(value, field);
          if (message) (errors[field] ??= []).push(message);
        }
      }
    }
    if (Object.keys(errors).length > 0) throw new SandraValidationError(errors);
  }
}
