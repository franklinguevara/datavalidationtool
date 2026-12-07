/** A failure with an HTTP status, raised by the project service and turned into `{ error }` by routes. */
export class ServiceError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'ServiceError';
  }
}

export const notFound = (what = 'Project') => new ServiceError(404, 'NOT_FOUND', `${what} not found`);
