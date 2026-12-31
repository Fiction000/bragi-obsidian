import { z } from 'zod'

// Zod decides whether to probe dynamic code generation when each schema is constructed.
z.config({ jitless: true })

export { z, ZodError } from 'zod'
