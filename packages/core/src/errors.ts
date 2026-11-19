/**
 * Domain errors thrown by core services. `code` is a translation key; the tRPC layer maps each
 * class to an HTTP-ish code (FORBIDDEN, NOT_FOUND, BAD_REQUEST, CONFLICT).
 */
export class DomainError extends Error {
  constructor(
    readonly code: string,
    message?: string,
  ) {
    super(message ?? code);
    this.name = new.target.name;
  }
}

export class AccessDeniedError extends DomainError {
  constructor(code = 'errors.core.accessDenied', message?: string) {
    super(code, message);
  }
}

export class NotFoundError extends DomainError {
  constructor(code = 'errors.core.notFound', message?: string) {
    super(code, message);
  }
}

export class ValidationError extends DomainError {
  constructor(code = 'errors.core.invalid', message?: string) {
    super(code, message);
  }
}

export class ConflictError extends DomainError {
  constructor(code = 'errors.core.conflict', message?: string) {
    super(code, message);
  }
}
