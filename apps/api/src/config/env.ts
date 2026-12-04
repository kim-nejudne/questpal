// The only place the API reads process.env (spec §13 Secrets). Errors name the variable, never its value.
export interface Env {
  PORT: number;
}

export function loadEnv(source: Record<string, string | undefined>): Env {
  const port = Number(source.PORT ?? '3001');
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('Invalid environment: PORT must be an integer from 1 to 65535');
  }
  return { PORT: port };
}
