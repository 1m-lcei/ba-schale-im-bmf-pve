export class SolverError extends Error {
  constructor(
    message: string,
    readonly userDetail: string,
  ) {
    super(message);
  }
}

export function solverErrorDetail(error: unknown): string {
  return error instanceof SolverError ? error.userDetail : '';
}
