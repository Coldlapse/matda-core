/**
 * Error codes are the only thing the server sends for failures.
 * Clients translate them (base locale `en`, plus `es-MX`, `ko`).
 */
export const ERROR_CODES = [
  "INVALID_INPUT",
  "SHEET_NOT_FOUND",
  "ROW_NOT_FOUND",
  "ROW_EXISTS",
  "ROW_DELETED",
  "ROW_NOT_DELETED",
  "COLUMN_NOT_FOUND",
  "WORKBOOK_NOT_FOUND",
  "STALE_BEFORE",
  "UNRESOLVED_CONFLICTS",
  "INVALID_DECISION",
  "UNSUPPORTED",
  "PERMISSION_DENIED",
  "INVALID_CREDENTIALS",
  "UNAUTHENTICATED",
  "REFRESH_REUSED",
  "NOT_IN_WORKBOOK",
  "NOT_FOUND",
  "LAST_ADMIN",
  /** Owner / Dev accounts are changed only from the server CLI, not through the app. */
  "PROTECTED_ACCOUNT",
  "CONFIRM_REQUIRED",
  "USER_EXISTS",
  "WEAK_PASSWORD",
  "IMPORT_UNREADABLE",
  "ADMIN_PROTECTED",
  "STAGE_NOT_OPEN",
  "BEFORE_IMPORT",
  "CLOSURE_READ_ONLY",
  "CLOSURE_NOT_CLOSED",
  "PREREQUISITE_MISSING",
  /** 2026-12-05: a closure name typed in by hand is already used by another closure. */
  "CLOSURE_NAME_TAKEN",
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

export class DomainError extends Error {
  readonly code: ErrorCode;
  readonly details: Readonly<Record<string, unknown>>;

  constructor(code: ErrorCode, details: Record<string, unknown> = {}) {
    super(`${code} ${JSON.stringify(details)}`);
    this.name = "DomainError";
    this.code = code;
    this.details = details;
  }
}
