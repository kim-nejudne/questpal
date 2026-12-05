import {
  BadRequestException,
  Injectable,
  type ArgumentMetadata,
  type PipeTransform,
} from '@nestjs/common';
import type { z } from 'zod';

type ZodDto<S extends z.ZodType> = { new (): z.infer<S>; schema: S };

/** A body or query class: `class StartBody extends zodDto(StartDemoSession) {}`. */
export function zodDto<S extends z.ZodType>(schema: S): ZodDto<S> {
  return class {
    static schema = schema;
  } as unknown as ZodDto<S>;
}

/**
 * Global pipe: every `@Body()` and whole `@Query()` is parsed by its `zodDto` schema (from
 * packages/shared). One without a schema is a programming error, so it fails loudly instead of
 * passing unparsed. A bad one is 400 with the failing field paths only, never Zod's messages or the input.
 */
@Injectable()
export class ZodBodyPipe implements PipeTransform {
  transform(value: unknown, metadata: ArgumentMetadata): unknown {
    if (metadata.type !== 'body' && metadata.type !== 'query') return value;
    const schema = (metadata.metatype as Partial<ZodDto<z.ZodType>> | undefined)?.schema;
    if (!schema) throw new Error(`@${metadata.type} without a zodDto schema`);
    // Express's query object may lack Object.prototype; a plain copy parses the same either way.
    const result = schema.safeParse(metadata.type === 'query' ? { ...(value as object) } : value);
    if (result.success) return result.data;
    const fields = [...new Set(result.error.issues.map((i) => i.path.join('.')))];
    throw new BadRequestException({ error: `invalid_${metadata.type}`, fields });
  }
}
